// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { collectClientDebugSnapshot, resetClientDebugSnapshotForTests } from '../lib/client-debug-snapshot';
import { useCallback, useRef, useState } from 'react';
import type { ComponentProps } from 'react';
import { STORAGE_KEYS, type Host, type Session } from '../lib/types';
import type { BridgeSettings } from '../lib/bridge-settings';
import type { TerminalQuickBarProps } from '../components/terminal/TerminalQuickBar';
import { resolveSessionGroupBoundaryProjection } from '../lib/session-group-viewport';
import { useSessionHistoryStorage } from '../hooks/useSessionHistoryStorage';
import { auditOpenTabsAgainstRemoteSessions } from '../lib/remote-tab-audit';
import {
  TerminalPage as TerminalPageBase,
  resolveTerminalSessionGroupSlotReplacement,
  resolveTerminalSessionGroupViewportSlots,
  resolveTerminalSessionGroupViewportProjection,
} from './TerminalPage';
import { renderTerminalShellUi } from '../lib/plugin-host/terminal-shell-ui-plugin';
import {
  SESSION_DRAWER_FILTER_STORAGE_KEY,
  serializeSessionDrawerFilterConfig,
  type SessionDrawerFilterConfig,
} from '../lib/plugin-session-drawer/session-drawer-visibility';
import {
  TerminalSessionDrawer,
  type TerminalSessionDrawerProps,
} from '../components/terminal/TerminalSessionDrawer';

// TerminalPage reads attachment counts from SessionContext (badge/drawer).
// These page-level tests render TerminalPage directly without the app-level
// SessionProvider, so provide the minimal session facade the page consumes.
vi.mock('../contexts/SessionContext', () => ({
  useSession: () => ({
    getPendingAttachmentCount: () => 0,
    getPendingAttachments: () => [],
  }),
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    getPlatform: () => 'web',
    isNativePlatform: () => false,
  },
  registerPlugin: () => ({
    addListener: vi.fn(async () => ({ remove: vi.fn() })),
  }),
}));

vi.mock('@capacitor/keyboard', () => ({
  Keyboard: {
    addListener: vi.fn(async () => ({ remove: vi.fn() })),
    hide: vi.fn(async () => undefined),
    show: vi.fn(async () => undefined),
  },
}));

vi.mock('../plugins/ImeAnchorPlugin', () => ({
  ImeAnchor: {
    show: vi.fn(async () => ({})),
    hide: vi.fn(async () => undefined),
    blur: vi.fn(async () => undefined),
    addListener: vi.fn(async () => ({ remove: vi.fn() })),
  },
}));

vi.mock('../components/terminal/TerminalHeader', () => ({
  TerminalHeader: () => <div data-testid="terminal-header" />,
}));

vi.mock('../components/terminal/TabManagerSheet', () => ({
  TabManagerSheet: () => null,
}));

vi.mock('../components/terminal/SessionScheduleSheet', () => ({
  SessionScheduleSheet: () => null,
}));

vi.mock('../components/terminal/RemoteScreenshotSheet', () => ({
  RemoteScreenshotSheet: () => null,
}));

const renderQuickBar = (props: TerminalQuickBarProps) => (
  <div
    data-testid="terminal-quickbar"
    data-file-transfer-supported={props.fileTransferSupported ? 'true' : 'false'}
  />
);

vi.mock('../components/TerminalView', () => ({
  TerminalView: ({ sessionId }: { sessionId: string }) => (
    <div data-testid={`terminal-view-${sessionId}`}>terminal:{sessionId}</div>
  ),
}));

function TerminalPage(props: ComponentProps<typeof TerminalPageBase>) {
  return (
    <TerminalPageBase
      {...props}
      renderQuickBar={renderQuickBar}
      renderTerminalShell={renderTerminalShellUi}
      renderSessionDrawer={(drawerProps) => <TerminalSessionDrawer {...drawerProps} />}
    />
  );
}

function makeSession(id: string): Session {
  return {
    id,
    hostId: `host-${id}`,
    connectionName: `conn-${id}`,
    bridgeHost: '100.127.23.27',
    bridgePort: 3333,
    sessionName: `tmux-${id}`,
    title: `tab-${id}`,
    ws: null,
    state: 'connected',
    hasUnread: false,
    createdAt: 1,
  };
}

function openCornerAction(corner: string, action: string) {
  fireEvent.click(screen.getByRole('button', { name: corner }));
  fireEvent.click(screen.getByRole('menuitem', { name: action }));
}

function makeRelayDevice(overrides: Partial<{
  deviceId: string;
  deviceName: string;
  hostId: string;
  endpointHost: string;
  includeDirectEndpoint: boolean;
  sessions: string[];
  sessionCwds: Record<string, string | undefined>;
  sessionCollab: Record<string, { role: 'master' | 'worker'; displayName: string; agentState?: string }>;
  daemonConnected: boolean;
}> = {}) {
  const deviceId = overrides.deviceId || 'device-mac-studio';
  const hostId = overrides.hostId || 'mac-studio';
  const endpointHost = overrides.endpointHost || '100.66.1.82';
  const now = new Date().toISOString();
  return {
    deviceId,
    deviceName: overrides.deviceName || 'Mac Studio',
    platform: 'darwin',
    appVersion: 'test',
    updatedAt: now,
    client: {
      connected: true,
      lastSeenAt: now,
    },
    daemon: {
      connected: overrides.daemonConnected ?? true,
      lastSeenAt: now,
      hostId,
      version: 'test',
      endpoints: [
        ...(overrides.includeDirectEndpoint === false ? [] : [{
          id: `direct:tailscale:${hostId}`,
          kind: 'tailscale' as const,
          host: endpointHost,
          port: 3333,
          authRequired: true,
          lastSeenAt: now,
        }]),
        {
          id: `relay-rtc:${hostId}`,
          kind: 'relay-rtc' as const,
          relayHostId: hostId,
          authRequired: true,
          lastSeenAt: now,
        },
      ],
      sessions: (overrides.sessions || []).map((name) => ({
        name,
        ...(Object.prototype.hasOwnProperty.call(overrides.sessionCwds || {}, name)
          ? (overrides.sessionCwds?.[name] ? { cwd: overrides.sessionCwds[name] } : {})
          : { cwd: '/Users/jason' }),
        ...(overrides.sessionCollab?.[name] ? { collab: overrides.sessionCollab[name] } : {}),
        title: name,
        updatedAt: now,
      })),
    },
  };
}

function LiveCatalogDrawerHarness({
  sessions,
  liveSessionNames,
}: {
  sessions: Session[];
  liveSessionNames: string[] | null;
}) {
  const [auditCompletionCount, setAuditCompletionCount] = useState(0);
  const { sessionGroups, pruneSessionGroupSelectionToRemoteTruth } = useSessionHistoryStorage([]);
  const sessionGroupsRef = useRef(sessionGroups);
  const sessionsRef = useRef(sessions);
  const prioritySessionIdsRef = useRef(sessions.map((session) => session.id));
  const openTabStateRef = useRef({ tabs: [], activeSessionId: sessions[0]?.id ?? null });
  const bridgeSettingsRef = useRef({
    targetHost: '127.0.0.1',
    targetPort: 8080,
    signalUrl: '',
    turnServerUrl: '',
    turnUsername: '',
    turnCredential: '',
    transportMode: 'auto',
  } as BridgeSettings);
  const hostsRef = useRef<Host[]>([]);
  const remoteOpenTabAuditTokenRef = useRef(0);
  sessionGroupsRef.current = sessionGroups;
  sessionsRef.current = sessions;
  prioritySessionIdsRef.current = sessions.map((session) => session.id);

  const onAuditRemoteSessions = useCallback(async (reason: 'drawer-open') => {
    try {
      await auditOpenTabsAgainstRemoteSessions(reason, {
        openTabStateRef,
        sessionGroups: sessionGroupsRef.current,
        bridgeSettingsRef,
        hostsRef,
        sessionsRef,
        prioritySessionIdsRef,
        manageTmuxSessionsOnOpenTransport: async () => liveSessionNames,
        remoteOpenTabAuditTokenRef,
        pruneSessionGroupSelectionToRemoteTruth,
      });
    } finally {
      setAuditCompletionCount((count) => count + 1);
    }
  }, [liveSessionNames, pruneSessionGroupSelectionToRemoteTruth]);

  return (
    <>
      <div data-testid="harness-session-group-count">
        {sessionGroups.reduce((total, group) => total + group.sessionNames.length, 0)}
      </div>
      <div data-testid="harness-audit-completion-count">{auditCompletionCount}</div>
      <TerminalPage
        sessions={sessions}
        sessionGroups={sessionGroups}
        activeSession={sessions[0] ?? null}
        onAuditRemoteSessions={onAuditRemoteSessions}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />
    </>
  );
}

describe('TerminalPage portrait session drawer', () => {
  beforeEach(() => {
    const storageBacking = new Map<string, string>();
    const storageShim = {
      get length() {
        return storageBacking.size;
      },
      clear() {
        storageBacking.clear();
      },
      getItem(key: string) {
        return storageBacking.has(key) ? storageBacking.get(key)! : null;
      },
      key(index: number) {
        return Array.from(storageBacking.keys())[index] ?? null;
      },
      removeItem(key: string) {
        storageBacking.delete(key);
      },
      setItem(key: string, value: string) {
        storageBacking.set(key, String(value));
      },
    } as Storage;
    vi.stubGlobal('localStorage', storageShim);
    localStorage.clear();
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 });
    Object.defineProperty(window, 'visualViewport', {
      configurable: true,
      value: {
        width: 390,
        height: 844,
        offsetTop: 0,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
    localStorage.clear();
  });

  it.each([3, 4])('keeps one debug producer when preparing, cancelling and promoting %i windows', count => {
    const panes = Array.from({ length: 4 }, (_, index) => {
      const id = 'window-' + index;
      return { id, size: 0.25, activeTabId: index < count ? id : '', tabs: index < count ? [{
        id, sessionId: id, content: { kind: 'stream' as const, connectionRef: 'host', targetRef: id },
      }] : [] };
    });
    const page = (key: string, candidate: boolean) => <TerminalPage key={key}
      workspaceCandidate={candidate} workspaceEditing={candidate || key === 'live'} workspaceId="work"
      workspaceLayout={key === 'live' ? { activePaneId: panes[0].id, panes: [panes[0]] }
        : { activePaneId: panes[0].id, panes, quadLayout: 'left' }}
      sessions={[]} activeSession={null} sessionGroups={[]} onSwitchSession={vi.fn()} onMoveSession={vi.fn()}
      onRenameSession={vi.fn()} onCloseSession={vi.fn()} onOpenConnections={vi.fn()}
      onOpenQuickTabPicker={vi.fn()} onResize={vi.fn()} onTerminalInput={vi.fn()}
      onTerminalViewportChange={vi.fn()} quickActions={[]} shortcutActions={[]} sessionDraft="" />;
    const snapshot = () => collectClientDebugSnapshot().sources['terminal-page'];
    const view = render(<>{page('live', false)}{page('first', true)}</>);
    expect(snapshot()).toMatchObject({ splitVisible: false });
    view.rerender(<>{page('live', false)}</>);
    expect(snapshot()).toMatchObject({ splitVisible: false });
    view.rerender(<>{page('live', false)}{page('second', true)}</>);
    view.rerender(<>{page('second', false)}</>);
    expect(snapshot()).toMatchObject({ splitVisible: true });
    view.unmount();
    expect(snapshot()).toBeUndefined();
  });

  it.each([true, false])('promotes a browser without forwarding the selection tap, atlas=%s', async atlas => {
    const change = vi.fn();
    const exit = vi.fn();
    const host = { id: 'host', daemonHostId: 'studio' };
    const targets = ['app', 'browser'].map((streamTargetId, index) => ({
      streamTargetId, workspaceAtlas: atlas, workspaceAtlasSlots: atlas,
      inputTarget: { kind: 'app-window' }, streamMode: 'interactive',
      videoTarget: { kind: 'app-window', pid: index + 1, windowId: String(index + 12),
        appBundleId: index ? 'com.apple.Safari' : 'test.app' },
    }));
    const request = vi.fn(async () => ({ targets }));
    const start = vi.fn();
    const panes = ['app', 'browser', 'empty1', 'empty2'].map((id, index) => ({
      id, size: 0.25, activeTabId: index < 2 ? id : '', tabs: index < 2 ? [{
        id, sessionId: id, content: { kind: index === 0 ? 'stream' as const : 'host-browser' as const,
          title: id, connectionRef: 'host', targetRef: id },
      }] : [],
    }));
    const page = (activePaneId: string) => <TerminalPage workspaceId="work"
      workspaceLayout={{ activePaneId, panes, quadLayout: 'bottom' }} onWorkspaceLayoutChange={change}
      workspaceHosts={[host as Host]} workspaceControls={[{ ...host, id: 'ctl', state: 'connected' } as Session]}
      onRequestRemoteWindowTargets={request as never} onRequestRemoteWindowStreamStart={start}
      onWorkspaceExit={exit}
      renderRemoteWindow={props => <button type="button" data-testid="receiver" onClick={props.onExplicitClose}>
        {props.workspaceAtlasFocus ?? props.pendingStreamLaunchIntent?.target.streamTargetId}
      </button>}
      sessions={[]} activeSession={null} sessionGroups={[]} onSwitchSession={vi.fn()} onMoveSession={vi.fn()}
      onRenameSession={vi.fn()} onCloseSession={vi.fn()} onOpenConnections={vi.fn()}
      onOpenQuickTabPicker={vi.fn()} onResize={vi.fn()} onTerminalInput={vi.fn()}
      onTerminalViewportChange={vi.fn()} quickActions={[]} shortcutActions={[]} sessionDraft="" />;
    const view = render(page('app'));
    const verify = async (active: string, preview: string) => {
      await waitFor(() => expect(screen.getByTestId('receiver').textContent).toBe(active));
      const button = screen.getByRole('button', { name: '切换到' + preview });
      expect(Boolean(button.querySelector('canvas'))).toBe(atlas);
      expect(button.textContent?.includes('更新主机可实时预览')).toBe(!atlas);
    };
    await verify('app', 'browser');
    fireEvent.click(screen.getByRole('button', { name: '切换到browser' }));
    expect(change.mock.calls.at(-1)?.[0].activePaneId).toBe('browser');
    view.rerender(page('browser'));
    await verify('browser', 'app');
    fireEvent.click(screen.getByRole('button', { name: '切换到app' }));
    expect(change.mock.calls.at(-1)?.[0].activePaneId).toBe('app');
    view.rerender(page('app'));
    await verify('app', 'browser');
    if (atlas) expect(request).toHaveBeenCalledOnce();
    expect(start).not.toHaveBeenCalled();
    change.mockClear();
    fireEvent.click(screen.getByTestId('receiver'));
    expect(exit).toHaveBeenCalledOnce();
    expect(change).not.toHaveBeenCalled();
  });

  it('keeps a restored Chrome split unobstructed when the remote TUI directory arrives', () => {
    const audit = vi.fn(async () => undefined);
    const panes = ['Chrome', 'Editor'].map(id => ({
      id, size: 0.5, activeTabId: id, tabs: [{
        id, sessionId: 'stream-' + id,
        content: { kind: 'stream' as const, title: id, connectionRef: 'mac-studio', targetRef: id },
      }],
    }));
    const page = (online: boolean) => <TerminalPage
      workspaceId="restored" workspaceLayout={{ activePaneId: 'Chrome', panes }}
      sessions={[]} activeSession={null} sessionGroups={[]}
      relayDevices={online ? [makeRelayDevice({ sessions: ['zterm'] })] : []}
      onAuditRemoteSessions={audit} onSwitchSession={vi.fn()} onMoveSession={vi.fn()}
      onRenameSession={vi.fn()} onCloseSession={vi.fn()} onOpenConnections={vi.fn()}
      onOpenQuickTabPicker={vi.fn()} onResize={vi.fn()} onTerminalInput={vi.fn()}
      onTerminalViewportChange={vi.fn()} quickActions={[]} shortcutActions={[]} sessionDraft="" />;
    const view = render(page(false));
    view.rerender(page(true));
    expect(screen.getByTestId('terminal-session-drawer').getAttribute('aria-hidden')).toBe('true');
    expect(audit).not.toHaveBeenCalled();
  });

  it('hides the header in portrait and opens the session drawer on right swipe', async () => {
    const sessions = [makeSession('s1'), makeSession('s2')];
    sessions[0]!.daemonHostId = 'daemon-a';
    sessions[1]!.daemonHostId = 'daemon-a';
    const sessionGroups = [{
      id: 'daemon-a',
      name: 'Daemon A',
      bridgeHost: '100.127.23.27',
      bridgePort: 3333,
      daemonHostId: 'daemon-a',
      authToken: 'token-a',
      sessionNames: ['tmux-s1', 'tmux-s2'],
      lastOpenedAt: 1,
    }];
    const onSwitchSession = vi.fn();
    const onOpenSettings = vi.fn();

    render(
      <TerminalPage
        sessions={sessions}
        sessionGroups={sessionGroups}
        activeSession={sessions[0]}
        onSwitchSession={onSwitchSession}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onOpenSettings={onOpenSettings}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    expect(screen.queryByTestId('terminal-header')).toBeNull();
    expect(screen.getByTestId('terminal-connection-status-strip')).toBeTruthy();
    expect(screen.getByTestId('terminal-corner-actions')).toBeTruthy();
    expect(screen.getByTestId('terminal-quickbar')).toBeTruthy();
    expect(screen.getByRole('button', { name: '窗口与目标' })).toBeTruthy();

    expect(screen.getByTestId('terminal-session-drawer').getAttribute('aria-hidden')).toBe('true');

    const swipeSurface = document.querySelector('[data-testid^="terminal-swipe-surface-"][data-swipe-enabled="true"]') as HTMLElement | null;
    expect(swipeSurface).toBeTruthy();
    const resolvedSwipeSurface = swipeSurface!;
    const activeSurfaceSessionId = resolvedSwipeSurface.getAttribute('data-testid')?.replace('terminal-swipe-surface-', '') || '';
    const targetSessionId = activeSurfaceSessionId === 's1' ? 's2' : 's1';
    fireEvent.touchStart(resolvedSwipeSurface, { touches: [{ clientX: 56, clientY: 200 }] });
    fireEvent.touchMove(resolvedSwipeSurface, {
      touches: [{ clientX: 236, clientY: 206 }],
      cancelable: true,
    });
    fireEvent.touchEnd(resolvedSwipeSurface, { changedTouches: [{ clientX: 236, clientY: 206 }] });

    expect(screen.getByTestId('terminal-session-drawer').getAttribute('aria-hidden')).toBe('false');
    expect(screen.queryByTestId('terminal-connection-status-strip')).toBeNull();
    expect(screen.queryByTestId('terminal-corner-actions')).toBeNull();
    expect(screen.queryByTestId('terminal-quickbar')).toBeNull();

    fireEvent.click(await screen.findByTestId(`terminal-session-drawer-select-${targetSessionId}`));
    expect(onSwitchSession).toHaveBeenCalledWith(targetSessionId);
  });

  it.each([false, true])('audits remote session truth once per drawer open transition (workspace %s)', async workspace => {
    const session = makeSession('s1');
    session.daemonHostId = 'daemon-a';
    const onAuditRemoteSessions = vi.fn(async () => undefined);

    render(
      <TerminalPage
        workspaceId={workspace ? 'manual' : undefined}
        workspaceLayout={workspace ? { activePaneId: 'terminal', panes: [{
          id: 'terminal', size: 1, activeTabId: 'tab-s1', tabs: [{ id: 'tab-s1', sessionId: session.id }],
        }] } : undefined}
        sessions={[session]}
        sessionGroups={[]}
        activeSession={session}
        onAuditRemoteSessions={onAuditRemoteSessions}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    expect(onAuditRemoteSessions).not.toHaveBeenCalled();
    openCornerAction('窗口与目标', '会话与窗口');
    await waitFor(() => expect(onAuditRemoteSessions).toHaveBeenCalledWith('drawer-open'));
    expect(onAuditRemoteSessions).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('terminal-session-drawer-close'));
    openCornerAction('窗口与目标', '会话与窗口');
    await waitFor(() => expect(onAuditRemoteSessions).toHaveBeenCalledTimes(2));
  });

  it('reconciles stale session groups to the confirmed live catalog on drawer open', async () => {
    const liveSessionNames = Array.from(
      { length: 34 },
      (_, index) => `live-${String(index + 1).padStart(2, '0')}`,
    );
    const staleSessionNames = [
      'collab-repro-a',
      'collab-repro-b',
      'collab-repro-c',
      'collab-repro-d',
      'collab-repro-e',
      'collab-repro-f',
      'collabdiag',
      'collabtest',
    ];
    localStorage.setItem(STORAGE_KEYS.SESSION_GROUPS, JSON.stringify([{
      id: 'daemon:daemon-a',
      name: 'Daemon A',
      bridgeHost: '100.127.23.27',
      bridgePort: 3333,
      daemonHostId: 'daemon-a',
      authToken: 'token-a',
      sessionNames: [...liveSessionNames, ...staleSessionNames],
      lastOpenedAt: 1,
    }]));

    const transportAnchor = makeSession('transport-anchor');
    transportAnchor.daemonHostId = 'daemon-a';
    transportAnchor.bridgeHost = '100.127.23.27';
    transportAnchor.bridgePort = 3333;
    transportAnchor.sessionName = 'transport-anchor';
    transportAnchor.title = 'transport-anchor';

    render(
      <LiveCatalogDrawerHarness
        sessions={[transportAnchor]}
        liveSessionNames={liveSessionNames}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('harness-session-group-count').textContent).toBe('42');
    });

    openCornerAction('窗口与目标', '会话与窗口');

    await waitFor(() => {
      expect(screen.getByTestId('harness-session-group-count').textContent).toBe('34');
      expect(screen.getAllByTestId(/^terminal-session-drawer-row-(?!chip-)/)).toHaveLength(34);
    });

    for (const sessionName of liveSessionNames) {
      expect(screen.getByText(sessionName)).toBeTruthy();
    }
    for (const sessionName of staleSessionNames) {
      expect(screen.queryByText(sessionName)).toBeNull();
    }
  });

  it('preserves stale session groups when the drawer-open catalog fetch is unknown', async () => {
    localStorage.setItem(STORAGE_KEYS.SESSION_GROUPS, JSON.stringify([{
      id: 'daemon:daemon-a',
      name: 'Daemon A',
      bridgeHost: '100.127.23.27',
      bridgePort: 3333,
      daemonHostId: 'daemon-a',
      authToken: 'token-a',
      sessionNames: ['live-1', 'stale-1'],
      lastOpenedAt: 1,
    }]));

    const transportAnchor = makeSession('transport-anchor');
    transportAnchor.daemonHostId = 'daemon-a';
    transportAnchor.bridgeHost = '100.127.23.27';
    transportAnchor.bridgePort = 3333;

    render(
      <LiveCatalogDrawerHarness
        sessions={[transportAnchor]}
        liveSessionNames={null}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('harness-session-group-count').textContent).toBe('2');
    });

    openCornerAction('窗口与目标', '会话与窗口');

    await waitFor(() => {
      expect(screen.getByTestId('harness-audit-completion-count').textContent).toBe('1');
    });
    expect(screen.getByTestId('harness-session-group-count').textContent).toBe('2');
    expect(screen.getByText('live-1')).toBeTruthy();
    expect(screen.getByText('stale-1')).toBeTruthy();
  });

  it('prunes stale session groups when the drawer-open catalog is confirmed empty', async () => {
    localStorage.setItem(STORAGE_KEYS.SESSION_GROUPS, JSON.stringify([{
      id: 'daemon:daemon-a',
      name: 'Daemon A',
      bridgeHost: '100.127.23.27',
      bridgePort: 3333,
      daemonHostId: 'daemon-a',
      authToken: 'token-a',
      sessionNames: ['live-1', 'stale-1'],
      lastOpenedAt: 1,
    }]));

    const transportAnchor = makeSession('transport-anchor');
    transportAnchor.daemonHostId = 'daemon-a';
    transportAnchor.bridgeHost = '100.127.23.27';
    transportAnchor.bridgePort = 3333;

    render(
      <LiveCatalogDrawerHarness
        sessions={[transportAnchor]}
        liveSessionNames={[]}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('harness-session-group-count').textContent).toBe('2');
    });

    openCornerAction('窗口与目标', '会话与窗口');

    await waitFor(() => {
      expect(screen.getByTestId('harness-audit-completion-count').textContent).toBe('1');
    });
    expect(screen.getByTestId('harness-session-group-count').textContent).toBe('0');
    expect(screen.queryByText('live-1')).toBeNull();
    expect(screen.queryByText('stale-1')).toBeNull();
  });

  it('renders only the plugin-provided session drawer slot render callback', () => {
    const session = makeSession('s1');
    session.daemonHostId = 'daemon-a';
    const renderDrawer = vi.fn((props: TerminalSessionDrawerProps) => (
      <div
        data-testid="plugin-session-drawer-slot"
        data-open={props.open ? 'true' : 'false'}
      />
    ));

    render(
      <TerminalPageBase
        sessions={[session]}
        sessionGroups={[]}
        activeSession={session}
        renderTerminalShell={renderTerminalShellUi}
        renderSessionDrawer={renderDrawer}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    expect(screen.queryByTestId('terminal-session-drawer')).toBeNull();
    expect(renderDrawer).toHaveBeenCalled();
    expect(screen.getByTestId('plugin-session-drawer-slot')).toBeTruthy();
  });

  it('keeps one portrait status row above the terminal stage with a Sessions button', () => {
    const session = makeSession('s1');
    session.daemonHostId = 'daemon-a';
    render(
      <TerminalPage
        sessions={[session]}
        sessionGroups={[]}
        activeSession={session}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onOpenSettings={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    const status = screen.getByTestId('terminal-connection-status-strip');
    const stage = screen.getByTestId('terminal-stage-shell');
    expect(screen.getByTestId('terminal-corner-actions')).toBeTruthy();
    expect(screen.getByRole('button', { name: '窗口与目标' })).toBeTruthy();
    expect(status.style.top).toBe('8px');
    expect(Number.parseInt(stage.style.top, 10)).toBeGreaterThan(Number.parseInt(status.style.top, 10) + 34);
  });

  it('keeps file-transfer capability enabled for a session', () => {
    const session = makeSession('s1');
    session.terminalBackend = 'herdr';
    render(
      <TerminalPage
        sessions={[session]}
        sessionGroups={[]}
        activeSession={session}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    expect(screen.getByTestId('terminal-quickbar').getAttribute('data-file-transfer-supported')).toBe('true');
    expect(screen.getByTestId('terminal-connection-status-backend').textContent).toBe('herdr');
  });

  it('keeps the portrait drawer reachable from the corner menu and edge swipe', () => {
    const session = makeSession('s1');
    render(
      <TerminalPage
        sessions={[session]}
        sessionGroups={[{
          id: 'host-s1',
          name: 'Host S1',
          bridgeHost: session.bridgeHost,
          bridgePort: session.bridgePort,
          sessionNames: [session.sessionName],
          lastOpenedAt: 1,
        }]}
        activeSession={session}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    expect(screen.getByRole('button', { name: '窗口与目标' })).toBeTruthy();
    expect(screen.getByTestId('terminal-session-drawer').getAttribute('aria-hidden')).toBe('true');
    const swipeSurface = document.querySelector(
      '[data-testid^="terminal-swipe-surface-"][data-swipe-enabled="true"]',
    ) as HTMLElement;
    fireEvent.touchStart(swipeSurface, { touches: [{ clientX: 56, clientY: 200 }] });
    fireEvent.touchMove(swipeSurface, {
      touches: [{ clientX: 236, clientY: 206 }],
      cancelable: true,
    });
    fireEvent.touchEnd(swipeSurface, { changedTouches: [{ clientX: 236, clientY: 206 }] });
    const drawer = screen.getByTestId('terminal-session-drawer');
    expect(drawer.getAttribute('aria-hidden')).toBe('false');
    expect(screen.getByTestId('terminal-session-drawer-header')).toBeTruthy();
    expect(screen.getByTestId('terminal-session-drawer-select-s1')).toBeTruthy();

    fireEvent.click(screen.getByTestId('terminal-session-drawer-close'));
    expect(drawer.getAttribute('aria-hidden')).toBe('true');
  });

  it('exposes Settings and upgrade entry from the portrait terminal shell', () => {
    const sessions = [makeSession('s1')];
    const onOpenSettings = vi.fn();

    render(
      <TerminalPage
        sessions={sessions}
        activeSession={sessions[0]}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onOpenSettings={onOpenSettings}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    openCornerAction('窗口与目标', '设置');
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it('shows live route and direction rates in the portrait top status strip without aggregate bandwidth', () => {
    const sessions = [makeSession('s1')];
    sessions[0]!.resolvedPath = 'ipv4';
    sessions[0]!.resolvedEndpoint = '192.168.1.20:3333';

    render(
      <TerminalPage
        sessions={sessions}
        activeSession={sessions[0]}
        getSessionDebugMetrics={() => ({
          uplinkBps: 1024,
          downlinkBps: 2048,
          renderHz: 0,
          pullHz: 0,
          transportBufferedBytes: 0,
          transportBackpressured: false,
          lastRenderCommitAt: 0,
          bufferPullActive: false,
          status: 'waiting',
          active: true,
          updatedAt: 1,
        })}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    expect(screen.getByTestId('terminal-connection-status-route').textContent).toContain('局域网');
    expect(screen.getByTestId('terminal-connection-status-session').textContent).toBe('tmux-s1');
    expect(screen.queryByTestId('terminal-connection-status-bandwidth')).toBeNull();
    expect(screen.getByTestId('terminal-connection-status-uplink').textContent).toBe('↑ 1.0 KB/s');
    expect(screen.getByTestId('terminal-connection-status-downlink').textContent).toBe('↓ 2.0 KB/s');
  });

  it('renames the remote tmux session only after a long press, not a click', async () => {
    const sessions = [makeSession('s1')];
    const onRenameRemoteSession = vi.fn(async () => undefined);

    render(
      <TerminalPage
        sessions={sessions}
        activeSession={sessions[0]}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onRenameRemoteSession={onRenameRemoteSession}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    const title = screen.getByTestId('terminal-connection-status-session');
    fireEvent.click(title);
    expect(screen.queryByRole('textbox', { name: '新的 session 名称' })).toBeNull();
    fireEvent.pointerDown(title, { button: 0, pointerId: 1 });
    await new Promise((resolve) => window.setTimeout(resolve, 550));
    fireEvent.pointerUp(title, { button: 0, pointerId: 1 });
    const renameInput = await screen.findByRole('textbox', { name: '新的 session 名称' });
    await waitFor(() => expect((renameInput as HTMLInputElement).value).toBe('tmux-s1'));
    fireEvent.change(renameInput, {
      target: { value: 'renamed-session' },
    });
    fireEvent.click(screen.getByRole('button', { name: '确认重命名' }));

    expect(onRenameRemoteSession).toHaveBeenCalledWith('s1', 'renamed-session');
    expect(screen.queryByTestId('terminal-connection-route-menu')).toBeNull();
  });

  it('surfaces a remote tmux rename failure without changing the visible title', async () => {
    const sessions = [makeSession('s1')];
    const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => undefined);

    render(
      <TerminalPage
        sessions={sessions}
        activeSession={sessions[0]}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onRenameRemoteSession={vi.fn(async () => { throw new Error('rename failed'); })}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    const title = screen.getByTestId('terminal-connection-status-session');
    fireEvent.pointerDown(title, { button: 0, pointerId: 1 });
    await new Promise((resolve) => window.setTimeout(resolve, 550));
    fireEvent.pointerUp(title, { button: 0, pointerId: 1 });
    fireEvent.change(screen.getByRole('textbox', { name: '新的 session 名称' }), {
      target: { value: 'renamed-session' },
    });
    fireEvent.click(screen.getByRole('button', { name: '确认重命名' }));

    await waitFor(() => expect(screen.getByTestId('rename-dialog-error').textContent).toContain('rename failed'));
    expect(screen.getByTestId('terminal-connection-status-session').textContent).toBe('tmux-s1');
    expect(screen.getByTestId('rename-dialog-input')).toBeTruthy();
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('shows standard reconnect progress in the portrait status strip without an error overlay', () => {
    const sessions = [makeSession('s1')];
    sessions[0]!.state = 'reconnecting';
    sessions[0]!.lastError = 'rtc data channel closed';
    sessions[0]!.resolvedPath = 'ipv4';
    sessions[0]!.resolvedEndpoint = '192.168.1.20:3333';

    render(
      <TerminalPage
        sessions={sessions}
        activeSession={sessions[0]}
        getSessionDebugMetrics={() => ({
          uplinkBps: 0,
          downlinkBps: 0,
          renderHz: 0,
          pullHz: 0,
          transportBufferedBytes: 0,
          transportBackpressured: false,
          lastRenderCommitAt: 0,
          bufferPullActive: false,
          status: 'reconnecting',
          active: true,
          updatedAt: 1,
        })}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    expect(screen.queryByTestId('terminal-network-banner')).toBeNull();
    expect(screen.getByTestId('terminal-connection-status-activity').textContent).toBe('正在重连');
    expect(screen.getByTestId('terminal-connection-status-route').textContent).toBe('正在重连');
    expect(screen.getByTestId('terminal-connection-status-strip').style.background).toBe('transparent');
    expect(screen.getByTestId('terminal-connection-status-strip').style.boxShadow).toBe('none');
  });

  it('does not show recovery banner while a reconnecting session still has wire traffic', () => {
    vi.useFakeTimers();
    const sessions = [makeSession('s1')];
    sessions[0]!.state = 'reconnecting';
    sessions[0]!.lastError = 'rtc data channel closed';
    sessions[0]!.resolvedPath = 'tailscale';
    sessions[0]!.resolvedEndpoint = '100.66.1.82:3333';

    render(
      <TerminalPage
        sessions={sessions}
        activeSession={sessions[0]}
        getSessionDebugMetrics={() => ({
          uplinkBps: 725,
          downlinkBps: 6200,
          renderHz: 0,
          pullHz: 0,
          transportBufferedBytes: 0,
          transportBackpressured: false,
          lastRenderCommitAt: 0,
          bufferPullActive: false,
          status: 'reconnecting',
          active: true,
          updatedAt: 1,
        })}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    expect(screen.queryByTestId('terminal-network-banner')).toBeNull();
    expect(screen.getByTestId('terminal-connection-status-activity').textContent).toBe('正在重连');
    expect(screen.getByTestId('terminal-connection-status-route').textContent).toBe('正在重连');
    expect(screen.getByTestId('terminal-connection-status-uplink').textContent).toBe('↑ 725 B/s');
    expect(screen.getByTestId('terminal-connection-status-downlink').textContent).toBe('↓ 6.1 KB/s');

    act(() => {
      vi.advanceTimersByTime(10_500);
    });

    expect(screen.queryByTestId('terminal-network-banner')).toBeNull();
    vi.useRealTimers();
  });

  it('shows the typed control-directory wait without highlighting the portrait status strip', () => {
    const sessions = [makeSession('s1')];
    sessions[0]!.state = 'reconnecting';
    sessions[0]!.lastConnectStage = 'connecting';
    sessions[0]!.lastError = 'waiting for confirmed control directory';

    render(
      <TerminalPage
        sessions={sessions}
        activeSession={sessions[0]}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    expect(screen.getByTestId('terminal-connection-status-activity').textContent).toBe('正在同步控制通道');
    expect(screen.queryByTestId('terminal-network-banner')).toBeNull();
    expect(screen.getByTestId('terminal-connection-status-strip').className).not.toContain('zterm-neo-status-strip');
  });

  it('keeps one portrait status strip bound to the active session after session switches', () => {
    const first = makeSession('s1');
    first.resolvedPath = 'ipv4';
    first.resolvedEndpoint = '192.168.1.20:3333';
    const second = makeSession('s2');
    second.resolvedPath = 'tailscale';
    second.resolvedEndpoint = '100.66.1.82:3333';
    const getSessionDebugMetrics = vi.fn((sessionId: string) => ({
      uplinkBps: sessionId === 's1' ? 1024 : 4096,
      downlinkBps: sessionId === 's1' ? 2048 : 8192,
      renderHz: 0,
      pullHz: 0,
      transportBufferedBytes: 0,
      transportBackpressured: false,
      lastRenderCommitAt: 0,
      bufferPullActive: false,
      status: 'waiting' as const,
      active: sessionId === 's2',
      updatedAt: 1,
    }));

    const view = render(
      <TerminalPage
        sessions={[first, second]}
        activeSession={first}
        getSessionDebugMetrics={getSessionDebugMetrics}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    expect(screen.getAllByTestId('terminal-connection-status-strip')).toHaveLength(1);
    expect(screen.getByTestId('terminal-connection-status-route').textContent).toContain('局域网');
    expect(screen.getByTestId('terminal-connection-status-session').textContent).toBe('tmux-s1');
    expect(screen.getByTestId('terminal-connection-status-uplink').textContent).toBe('↑ 1.0 KB/s');
    expect(screen.getByTestId('terminal-connection-status-downlink').textContent).toBe('↓ 2.0 KB/s');

    view.rerender(
      <TerminalPage
        sessions={[first, second]}
        activeSession={second}
        getSessionDebugMetrics={getSessionDebugMetrics}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    expect(screen.getAllByTestId('terminal-connection-status-strip')).toHaveLength(1);
    expect(screen.getByTestId('terminal-connection-status-route').textContent).toContain('Tailscale');
    expect(screen.getByTestId('terminal-connection-status-session').textContent).toBe('tmux-s2');
    expect(screen.getByTestId('terminal-connection-status-uplink').textContent).toBe('↑ 4.0 KB/s');
    expect(screen.getByTestId('terminal-connection-status-downlink').textContent).toBe('↓ 8.0 KB/s');
    expect(screen.getByTestId('terminal-connection-status-route').textContent).not.toContain('局域网');
  });

  it('opens the portrait route selector and sends the manual websocket preference', () => {
    const sessions = [makeSession('s1')];
    sessions[0]!.resolvedPath = 'rtc-relay';
    sessions[0]!.resolvedRelayTransport = 'turn';
    const onUseWebSocketSession = vi.fn();

    render(
      <TerminalPage
        sessions={sessions}
        activeSession={sessions[0]}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onUseWebSocketSession={onUseWebSocketSession}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    fireEvent.click(screen.getByTestId('terminal-connection-status-strip'));
    fireEvent.click(screen.getByTestId('terminal-route-option-websocket'));

    expect(onUseWebSocketSession).toHaveBeenCalledWith('s1');
  });

  it('routes drawer plus action to the quick tab picker', () => {
    const sessions = [makeSession('s1'), makeSession('s2')];
    const onOpenQuickTabPicker = vi.fn();

    render(
      <TerminalPage
        sessions={sessions}
        activeSession={sessions[0]}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={onOpenQuickTabPicker}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    const swipeSurface = document.querySelector('[data-testid^="terminal-swipe-surface-"][data-swipe-enabled="true"]') as HTMLElement | null;
    expect(swipeSurface).toBeTruthy();
    const resolvedSwipeSurface = swipeSurface!;
    fireEvent.touchStart(resolvedSwipeSurface, { touches: [{ clientX: 56, clientY: 200 }] });
    fireEvent.touchMove(resolvedSwipeSurface, {
      touches: [{ clientX: 236, clientY: 206 }],
      cancelable: true,
    });
    fireEvent.touchEnd(resolvedSwipeSurface, { changedTouches: [{ clientX: 236, clientY: 206 }] });

    fireEvent.touchEnd(screen.getByTestId('terminal-session-drawer-add'), {
      changedTouches: [{ clientX: 180, clientY: 560 }],
    });
    expect(screen.getByTestId('terminal-session-drawer-new-session-dialog')).toBeTruthy();
    fireEvent.click(screen.getByText('创建'));
    expect(onOpenQuickTabPicker).toHaveBeenCalled();
  });

  it('merges direct endpoint sessions into the Relay daemon host rail identity', async () => {
    const directSession = makeSession('direct-rcc');
    directSession.bridgeHost = '100.66.1.82';
    directSession.bridgePort = 3333;
    directSession.sessionName = 'rcc';
    directSession.title = 'rcc';
    directSession.connectionName = '100.66.1.82';

    render(
      <TerminalPage
        sessions={[directSession]}
        activeSession={directSession}
        sessionGroups={[{
          id: 'group-direct-mac-studio',
          name: '100.66.1.82',
          bridgeHost: '100.66.1.82',
          bridgePort: 3333,
          sessionNames: ['rcc'],
          lastOpenedAt: 1,
        }]}
        relayDevices={[
          makeRelayDevice({ sessions: ['rcc'] }),
          makeRelayDevice({
            deviceId: 'device-windows',
            deviceName: 'Windows PC',
            hostId: 'windows-pc',
            endpointHost: '100.66.1.90',
          }),
        ]}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    const swipeSurface = document.querySelector('[data-testid^="terminal-swipe-surface-"][data-swipe-enabled="true"]') as HTMLElement | null;
    expect(swipeSurface).toBeTruthy();
    fireEvent.touchStart(swipeSurface!, { touches: [{ clientX: 56, clientY: 200 }] });
    fireEvent.touchMove(swipeSurface!, {
      touches: [{ clientX: 236, clientY: 206 }],
      cancelable: true,
    });
    fireEvent.touchEnd(swipeSurface!, { changedTouches: [{ clientX: 236, clientY: 206 }] });

    expect(await screen.findByTestId('terminal-session-drawer-host-mac-studio')).toBeTruthy();
    expect(screen.queryByTestId('terminal-session-drawer-host-100.66.1.82:3333')).toBeNull();
    expect(screen.getByTestId('terminal-session-drawer-row-direct-rcc')).toBeTruthy();
  });

  it('enumerates each canonical daemon session once when direct and Relay history overlap', async () => {
    const directSession = makeSession('direct-rcc');
    directSession.bridgeHost = '100.66.1.82';
    directSession.bridgePort = 3333;
    directSession.sessionName = 'rcc';
    directSession.title = 'rcc';
    directSession.connectionName = '100.66.1.82';

    render(
      <TerminalPage
        sessions={[directSession]}
        activeSession={directSession}
        sessionGroups={[
          {
            id: 'group-direct-mac-studio',
            name: '100.66.1.82',
            bridgeHost: '100.66.1.82',
            bridgePort: 3333,
            sessionNames: ['rcc', 'freehand'],
            lastOpenedAt: 2,
          },
          {
            id: 'daemon:mac-studio',
            name: 'Mac Studio',
            bridgeHost: '',
            bridgePort: 3333,
            daemonHostId: 'mac-studio',
            relayEndpointCandidates: [{
              id: 'relay-rtc:mac-studio',
              kind: 'relay-rtc' as const,
              relayHostId: 'mac-studio',
              authRequired: true,
              lastSeenAt: '2026-07-17T00:00:00.000Z',
            }],
            sessionNames: ['rcc', 'freehand'],
            lastOpenedAt: 1,
          },
        ]}
        relayDevices={[
          makeRelayDevice({
            sessions: ['rcc', 'freehand'],
          }),
        ]}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    const swipeSurface = document.querySelector('[data-testid^="terminal-swipe-surface-"][data-swipe-enabled="true"]') as HTMLElement | null;
    expect(swipeSurface).toBeTruthy();
    fireEvent.touchStart(swipeSurface!, { touches: [{ clientX: 56, clientY: 200 }] });
    fireEvent.touchMove(swipeSurface!, {
      touches: [{ clientX: 236, clientY: 206 }],
      cancelable: true,
    });
    fireEvent.touchEnd(swipeSurface!, { changedTouches: [{ clientX: 236, clientY: 206 }] });

    expect(await screen.findByTestId('terminal-session-drawer-row-direct-rcc')).toBeTruthy();
    const drawerList = within(screen.getByTestId('terminal-session-drawer-list'));
    expect(drawerList.getAllByText('rcc')).toHaveLength(1);
    expect(drawerList.getAllByText('freehand')).toHaveLength(1);
  });

  it('deduplicates drawer rows that share a physical endpoint and session name when identity keys differ', async () => {
    const directSession = makeSession('direct-rcc');
    directSession.bridgeHost = '100.66.1.82';
    directSession.bridgePort = 3333;
    directSession.daemonHostId = undefined;
    directSession.sessionName = 'rcc';
    directSession.title = 'rcc';
    directSession.connectionName = '100.66.1.82';

    render(
      <TerminalPage
        sessions={[directSession]}
        activeSession={directSession}
        sessionGroups={[
          {
            id: 'group-direct-mac-studio',
            name: '100.66.1.82',
            bridgeHost: '100.66.1.82',
            bridgePort: 3333,
            sessionNames: ['rcc'],
            lastOpenedAt: 2,
          },
          {
            id: 'daemon:mac-studio',
            name: 'Mac Studio',
            bridgeHost: '100.66.1.82',
            bridgePort: 3333,
            daemonHostId: 'mac-studio',
            sessionNames: ['rcc'],
            lastOpenedAt: 1,
          },
        ]}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onOpenDrawerRemoteSession={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    const swipeSurface = document.querySelector('[data-testid^="terminal-swipe-surface-"][data-swipe-enabled="true"]') as HTMLElement | null;
    expect(swipeSurface).toBeTruthy();
    fireEvent.touchStart(swipeSurface!, { touches: [{ clientX: 56, clientY: 200 }] });
    fireEvent.touchMove(swipeSurface!, {
      touches: [{ clientX: 236, clientY: 206 }],
      cancelable: true,
    });
    fireEvent.touchEnd(swipeSurface!, { changedTouches: [{ clientX: 236, clientY: 206 }] });

    await waitFor(() => expect(screen.getByTestId('terminal-session-drawer-list')).toBeTruthy());
    const drawerList = within(screen.getByTestId('terminal-session-drawer-list'));
    expect(drawerList.getAllByTestId(/^terminal-session-drawer-row-(?!chip-)/)).toHaveLength(1);
    expect(drawerList.getAllByText('rcc')).toHaveLength(1);
  });

  it('uses saved server daemon identity aliases when Relay directory only exposes rtc endpoint', async () => {
    const directSession = makeSession('direct-rcc');
    directSession.bridgeHost = '100.66.1.82';
    directSession.bridgePort = 3333;
    directSession.sessionName = 'rcc';
    directSession.title = 'rcc';
    directSession.connectionName = '100.66.1.82';

    render(
      <TerminalPage
        sessions={[directSession]}
        activeSession={directSession}
        sessionGroups={[{
          id: 'group-direct-mac-studio',
          name: '100.66.1.82',
          bridgeHost: '100.66.1.82',
          bridgePort: 3333,
          sessionNames: ['rcc'],
          lastOpenedAt: 1,
        }]}
        relayDevices={[
          makeRelayDevice({ includeDirectEndpoint: false, sessions: ['rcc'] }),
          makeRelayDevice({
            deviceId: 'device-windows',
            deviceName: 'Windows PC',
            hostId: 'windows-pc',
            endpointHost: '100.66.1.90',
          }),
        ]}
        serverIdentityAliasInputs={[{
          bridgeHost: '100.66.1.82',
          bridgePort: 3333,
          daemonHostId: 'mac-studio',
          connectionName: 'Mac Studio',
        }]}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    const swipeSurface = document.querySelector('[data-testid^="terminal-swipe-surface-"][data-swipe-enabled="true"]') as HTMLElement | null;
    expect(swipeSurface).toBeTruthy();
    fireEvent.touchStart(swipeSurface!, { touches: [{ clientX: 56, clientY: 200 }] });
    fireEvent.touchMove(swipeSurface!, {
      touches: [{ clientX: 236, clientY: 206 }],
      cancelable: true,
    });
    fireEvent.touchEnd(swipeSurface!, { changedTouches: [{ clientX: 236, clientY: 206 }] });

    await waitFor(() => {
      expect(screen.getByTestId('terminal-session-drawer-host-mac-studio').textContent).toContain('1');
    }, { timeout: 3000 });
    await waitFor(() => {
      expect(screen.queryByTestId('terminal-session-drawer-host-100.66.1.82:3333')).toBeNull();
    }, { timeout: 3000 });
    expect(screen.getByTestId('terminal-session-drawer-row-direct-rcc')).toBeTruthy();
  });

  it('does not infer an rtc-only daemon identity from a unique common session catalog', async () => {
    const directSession = makeSession('direct-rcc');
    directSession.bridgeHost = '100.66.1.82';
    directSession.bridgePort = 3333;
    directSession.sessionName = 'rcc';
    directSession.title = 'rcc';

    render(
      <TerminalPage
        sessions={[directSession]}
        activeSession={directSession}
        sessionGroups={[{
          id: 'group-direct-mac-studio',
          name: '100.66.1.82',
          bridgeHost: '100.66.1.82',
          bridgePort: 3333,
          sessionNames: ['rcc', 'freehand'],
          lastOpenedAt: 1,
        }]}
        relayDevices={[
          makeRelayDevice({
            includeDirectEndpoint: false,
            sessions: ['rcc', 'freehand', 'onestop'],
          }),
          makeRelayDevice({
            deviceId: 'device-windows',
            deviceName: 'Windows PC',
            hostId: 'windows-pc',
            endpointHost: '100.66.1.90',
            sessions: ['powershell'],
          }),
        ]}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    const swipeSurface = document.querySelector('[data-testid^="terminal-swipe-surface-"][data-swipe-enabled="true"]') as HTMLElement | null;
    expect(swipeSurface).toBeTruthy();
    fireEvent.touchStart(swipeSurface!, { touches: [{ clientX: 56, clientY: 200 }] });
    fireEvent.touchMove(swipeSurface!, { touches: [{ clientX: 236, clientY: 206 }], cancelable: true });
    fireEvent.touchEnd(swipeSurface!, { changedTouches: [{ clientX: 236, clientY: 206 }] });

    expect((await screen.findByTestId('terminal-session-drawer-host-100.66.1.82:3333')).textContent).toContain('2');
    expect(screen.getByTestId('terminal-session-drawer-host-mac-studio').textContent).toContain('3');
  });

  it('does not render an empty direct runtime host rail when the Relay catalog owns the drawer group', async () => {
    const directSession = makeSession('direct-zterm');
    directSession.bridgeHost = '100.66.1.82';
    directSession.bridgePort = 3333;
    directSession.daemonHostId = undefined;
    directSession.sessionName = 'zterm';
    directSession.title = 'zterm';

    render(
      <TerminalPage
        sessions={[directSession]}
        activeSession={directSession}
        sessionGroups={[{
          id: 'daemon:mac-studio',
          name: 'Mac Studio',
          bridgeHost: '',
          bridgePort: 3333,
          daemonHostId: 'mac-studio',
          relayEndpointCandidates: [{
            id: 'relay-rtc:mac-studio',
            kind: 'relay-rtc' as const,
            relayHostId: 'mac-studio',
            authRequired: true,
            lastSeenAt: '2026-07-17T00:00:00.000Z',
          }],
          sessionNames: ['zterm', 'rcc'],
          lastOpenedAt: 1,
        }]}
        relayDevices={[
          makeRelayDevice({
            includeDirectEndpoint: false,
            sessions: ['zterm', 'rcc'],
          }),
          makeRelayDevice({
            deviceId: 'device-windows',
            deviceName: 'Windows PC',
            hostId: 'windows-pc',
            includeDirectEndpoint: false,
            sessions: ['server'],
          }),
        ]}
        serverIdentityAliasInputs={[{
          bridgeHost: '100.66.1.82',
          bridgePort: 3333,
          daemonHostId: 'mac-studio',
          connectionName: 'Mac Studio',
        }]}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    const swipeSurface = document.querySelector('[data-testid^="terminal-swipe-surface-"][data-swipe-enabled="true"]') as HTMLElement | null;
    expect(swipeSurface).toBeTruthy();
    fireEvent.touchStart(swipeSurface!, { touches: [{ clientX: 56, clientY: 200 }] });
    fireEvent.touchMove(swipeSurface!, { touches: [{ clientX: 236, clientY: 206 }], cancelable: true });
    fireEvent.touchEnd(swipeSurface!, { changedTouches: [{ clientX: 236, clientY: 206 }] });

    expect((await screen.findByTestId('terminal-session-drawer-host-mac-studio')).textContent).toContain('2');
    expect(screen.queryByTestId('terminal-session-drawer-host-100.66.1.82:3333')).toBeNull();
  });

  it('opens an rtc-only aliased drawer session with a route-aware target instead of the stale direct group target', async () => {
    const directSession = makeSession('direct-rcc');
    directSession.bridgeHost = '100.66.1.82';
    directSession.bridgePort = 3333;
    directSession.daemonHostId = undefined;
    directSession.sessionName = 'rcc';
    directSession.title = 'rcc';
    const onOpenDrawerRemoteSession = vi.fn(() => 'runtime-freehand');
    const onWorkspaceLayoutChange = vi.fn();

    render(
      <TerminalPage
        sessions={[directSession]}
        activeSession={directSession}
        workspaceId="drawer-page"
        workspaceLayout={{ activePaneId: 'drawer-pane', panes: [{
          id: 'drawer-pane', size: 1, activeTabId: 'tab-direct-rcc',
          tabs: [{ id: 'tab-direct-rcc', sessionId: directSession.id }],
        }] }}
        onWorkspaceLayoutChange={onWorkspaceLayoutChange}
        sessionGroups={[{
          id: 'group-direct-mac-studio',
          name: '100.66.1.82',
          bridgeHost: '100.66.1.82',
          bridgePort: 3333,
          sessionNames: ['rcc', 'freehand'],
          lastOpenedAt: 1,
        }]}
        relayDevices={[
          makeRelayDevice({
            includeDirectEndpoint: false,
            sessions: ['rcc', 'freehand', 'onestop'],
          }),
        ]}
        serverIdentityAliasInputs={[{
          bridgeHost: '100.66.1.82',
          bridgePort: 3333,
          daemonHostId: 'mac-studio',
          connectionName: 'Mac Studio',
        }]}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onOpenDrawerRemoteSession={onOpenDrawerRemoteSession}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    const swipeSurface = document.querySelector('[data-testid^="terminal-swipe-surface-"][data-swipe-enabled="true"]') as HTMLElement | null;
    expect(swipeSurface).toBeTruthy();
    fireEvent.touchStart(swipeSurface!, { touches: [{ clientX: 56, clientY: 200 }] });
    fireEvent.touchMove(swipeSurface!, { touches: [{ clientX: 236, clientY: 206 }], cancelable: true });
    fireEvent.touchEnd(swipeSurface!, { changedTouches: [{ clientX: 236, clientY: 206 }] });

    fireEvent.click(await screen.findByTestId('terminal-session-drawer-select-remote:daemon:mac-studio::session:freehand'));

    expect(onWorkspaceLayoutChange).toHaveBeenLastCalledWith(expect.objectContaining({
      panes: [expect.objectContaining({ id: 'drawer-pane', activeTabId: 'tab-runtime-freehand' })],
    }));
    expect(onOpenDrawerRemoteSession).toHaveBeenCalledWith(
      expect.objectContaining({
        bridgeHost: '100.66.1.82',
        bridgePort: 3333,
        daemonHostId: 'mac-studio',
        relayHostId: 'mac-studio',
        transportMode: 'auto',
        relayEndpointCandidates: [expect.objectContaining({
          kind: 'relay-rtc',
          relayHostId: 'mac-studio',
        })],
      }),
      'freehand',
    );
  });

  it('attaches a live catalog row through the online daemon endpoint when saved group host is stale', async () => {
    const activeSession = makeSession('drawer-anchor');
    activeSession.daemonHostId = 'other-daemon';
    const onOpenDrawerRemoteSession = vi.fn();

    render(
      <TerminalPage
        sessions={[activeSession]}
        activeSession={activeSession}
        sessionGroups={[{
          id: 'stale-mac-studio-group',
          name: 'Mac Studio',
          bridgeHost: '10.0.0.9',
          bridgePort: 3333,
          daemonHostId: 'mac-studio',
          sessionNames: ['routecodex-1'],
          lastOpenedAt: 1,
        }]}
        relayDevices={[makeRelayDevice({ sessions: ['routecodex-1'] })]}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onOpenDrawerRemoteSession={onOpenDrawerRemoteSession}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    const swipeSurface = document.querySelector('[data-testid^="terminal-swipe-surface-"][data-swipe-enabled="true"]') as HTMLElement | null;
    expect(swipeSurface).toBeTruthy();
    fireEvent.touchStart(swipeSurface!, { touches: [{ clientX: 56, clientY: 200 }] });
    fireEvent.touchMove(swipeSurface!, { touches: [{ clientX: 236, clientY: 206 }], cancelable: true });
    fireEvent.touchEnd(swipeSurface!, { changedTouches: [{ clientX: 236, clientY: 206 }] });

    fireEvent.click(await screen.findByTestId('terminal-session-drawer-select-remote:daemon:mac-studio::session:routecodex-1'));

    expect(onOpenDrawerRemoteSession).toHaveBeenCalledWith(
      expect.objectContaining({
        bridgeHost: '100.66.1.82',
        bridgePort: 3333,
        daemonHostId: 'mac-studio',
        relayHostId: 'mac-studio',
      }),
      'routecodex-1',
    );
  });

  it('switches an already-open direct drawer row locally when Relay owns the catalog', async () => {
    const activeSession = makeSession('active-zterm');
    activeSession.bridgeHost = '100.66.1.82';
    activeSession.bridgePort = 3333;
    activeSession.daemonHostId = undefined;
    activeSession.sessionName = 'zterm';
    activeSession.title = 'zterm';
    const directSession = makeSession('direct-rcc');
    directSession.bridgeHost = '100.66.1.82';
    directSession.bridgePort = 3333;
    directSession.daemonHostId = undefined;
    directSession.sessionName = 'rcc';
    directSession.title = 'rcc';
    const onOpenDrawerRemoteSession = vi.fn(() => 'direct-rcc');
    const onSwitchSession = vi.fn();

    render(
      <TerminalPage
        sessions={[activeSession, directSession]}
        activeSession={activeSession}
        sessionGroups={[{
          id: 'group-direct-mac-studio',
          name: '100.66.1.82',
          bridgeHost: '100.66.1.82',
          bridgePort: 3333,
          sessionNames: ['zterm', 'rcc', 'freehand'],
          lastOpenedAt: 1,
        }]}
        relayDevices={[
          makeRelayDevice({
            includeDirectEndpoint: false,
            sessions: ['zterm', 'rcc', 'freehand', 'onestop'],
          }),
        ]}
        serverIdentityAliasInputs={[{
          bridgeHost: '100.66.1.82',
          bridgePort: 3333,
          daemonHostId: 'mac-studio',
          connectionName: 'Mac Studio',
        }]}
        onSwitchSession={onSwitchSession}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onOpenDrawerRemoteSession={onOpenDrawerRemoteSession}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    const swipeSurface = document.querySelector('[data-testid^="terminal-swipe-surface-"][data-swipe-enabled="true"]') as HTMLElement | null;
    expect(swipeSurface).toBeTruthy();
    fireEvent.touchStart(swipeSurface!, { touches: [{ clientX: 56, clientY: 200 }] });
    fireEvent.touchMove(swipeSurface!, { touches: [{ clientX: 236, clientY: 206 }], cancelable: true });
    fireEvent.touchEnd(swipeSurface!, { changedTouches: [{ clientX: 236, clientY: 206 }] });

    fireEvent.click(await screen.findByTestId('terminal-session-drawer-select-direct-rcc'));

    expect(onSwitchSession).toHaveBeenCalledWith('direct-rcc');
    expect(onOpenDrawerRemoteSession).not.toHaveBeenCalled();
  });

  it('recomputes drawer enumeration when only the Relay session catalog changes', async () => {
    const directSession = makeSession('direct-rcc');
    directSession.bridgeHost = '100.66.1.82';
    directSession.bridgePort = 3333;
    directSession.sessionName = 'rcc';
    directSession.title = 'rcc';
    const sessions = [directSession];
    const sessionGroups = [{
      id: 'group-direct-mac-studio',
      name: '100.66.1.82',
      bridgeHost: '100.66.1.82',
      bridgePort: 3333,
      sessionNames: ['rcc', 'freehand'],
      lastOpenedAt: 1,
    }];
    const quickActions: never[] = [];
    const shortcutActions: never[] = [];
    const handlers = {
      onSwitchSession: vi.fn(),
      onMoveSession: vi.fn(),
      onRenameSession: vi.fn(),
      onCloseSession: vi.fn(),
      onOpenConnections: vi.fn(),
      onOpenQuickTabPicker: vi.fn(),
      onResize: vi.fn(),
      onTerminalInput: vi.fn(),
      onTerminalViewportChange: vi.fn(),
    };

    const { rerender } = render(
      <TerminalPage
        sessions={sessions}
        activeSession={directSession}
        sessionGroups={sessionGroups}
        relayDevices={[
          makeRelayDevice({
            includeDirectEndpoint: false,
            sessions: [],
          }),
          makeRelayDevice({
            deviceId: 'device-windows',
            deviceName: 'Windows PC',
            hostId: 'windows-pc',
            endpointHost: '100.66.1.90',
            includeDirectEndpoint: false,
            sessions: ['powershell'],
          }),
        ]}
        serverIdentityAliasInputs={[{
          bridgeHost: '100.66.1.82',
          bridgePort: 3333,
          daemonHostId: 'mac-studio',
          connectionName: 'Mac Studio',
        }]}
        {...handlers}
        quickActions={quickActions}
        shortcutActions={shortcutActions}
        sessionDraft=""
      />,
    );

    rerender(
      <TerminalPage
        sessions={sessions}
        activeSession={directSession}
        sessionGroups={sessionGroups}
        relayDevices={[
          makeRelayDevice({
            includeDirectEndpoint: false,
            sessions: ['rcc', 'freehand', 'onestop'],
          }),
          makeRelayDevice({
            deviceId: 'device-windows',
            deviceName: 'Windows PC',
            hostId: 'windows-pc',
            endpointHost: '100.66.1.90',
            includeDirectEndpoint: false,
            sessions: ['powershell'],
          }),
        ]}
        serverIdentityAliasInputs={[{
          bridgeHost: '100.66.1.82',
          bridgePort: 3333,
          daemonHostId: 'mac-studio',
          connectionName: 'Mac Studio',
        }]}
        {...handlers}
        quickActions={quickActions}
        shortcutActions={shortcutActions}
        sessionDraft=""
      />,
    );

    const swipeSurface = document.querySelector('[data-testid^="terminal-swipe-surface-"][data-swipe-enabled="true"]') as HTMLElement | null;
    expect(swipeSurface).toBeTruthy();
    fireEvent.touchStart(swipeSurface!, { touches: [{ clientX: 56, clientY: 200 }] });
    fireEvent.touchMove(swipeSurface!, { touches: [{ clientX: 236, clientY: 206 }], cancelable: true });
    fireEvent.touchEnd(swipeSurface!, { changedTouches: [{ clientX: 236, clientY: 206 }] });

    expect((await screen.findByTestId('terminal-session-drawer-host-mac-studio')).textContent).toContain('3');
    expect(screen.queryByTestId('terminal-session-drawer-host-100.66.1.82:3333')).toBeNull();
  });

  it('projects only the confirmed Relay session catalog and ignores zombie local history', async () => {
    const anchor = makeSession('anchor');
    anchor.daemonHostId = 'mac-studio';
    anchor.bridgeHost = '100.66.1.82';
    anchor.sessionName = 'current';
    anchor.title = 'current';

    render(
      <TerminalPage
        sessions={[anchor]}
        activeSession={anchor}
        sessionGroups={[{
          id: 'daemon:mac-studio',
          name: 'Mac Studio',
          bridgeHost: '100.66.1.82',
          bridgePort: 3333,
          daemonHostId: 'mac-studio',
          terminalBackend: 'tmux',
          sessionNames: ['current', 'dsh-tui', 'routecodex-5'],
          missingSessionNames: ['dsh-tui', 'routecodex-5'],
          lastOpenedAt: 1,
        }]}
        relayDevices={[makeRelayDevice({ sessions: ['current'] })]}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    const swipeSurface = document.querySelector('[data-testid^="terminal-swipe-surface-"][data-swipe-enabled="true"]') as HTMLElement | null;
    expect(swipeSurface).toBeTruthy();
    fireEvent.touchStart(swipeSurface!, { touches: [{ clientX: 56, clientY: 200 }] });
    fireEvent.touchMove(swipeSurface!, { touches: [{ clientX: 236, clientY: 206 }], cancelable: true });
    fireEvent.touchEnd(swipeSurface!, { changedTouches: [{ clientX: 236, clientY: 206 }] });

    expect(await screen.findByText('current')).toBeTruthy();
    expect(screen.queryByText('dsh-tui')).toBeNull();
    expect(screen.queryByText('routecodex-5')).toBeNull();
  });

  it('projects only the daemon-published Relay catalog without a drawer refresh', async () => {
    const anchor = makeSession('anchor');
    const handlers = {
      onSwitchSession: vi.fn(),
      onMoveSession: vi.fn(),
      onRenameSession: vi.fn(),
      onCloseSession: vi.fn(),
      onOpenConnections: vi.fn(),
      onOpenQuickTabPicker: vi.fn(),
      onResize: vi.fn(),
      onTerminalInput: vi.fn(),
      onTerminalViewportChange: vi.fn(),
    };
    const { rerender } = render(
      <TerminalPage
        sessions={[anchor]}
        activeSession={anchor}
        sessionGroups={[]}
        relayDevices={[makeRelayDevice({ sessions: [] })]}
        {...handlers}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    rerender(
      <TerminalPage
        sessions={[anchor]}
        activeSession={anchor}
        sessionGroups={[]}
        relayDevices={[makeRelayDevice({ sessions: ['live-session'] })]}
        {...handlers}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    const swipeSurface = document.querySelector('[data-testid^="terminal-swipe-surface-"][data-swipe-enabled="true"]') as HTMLElement | null;
    expect(swipeSurface).toBeTruthy();
    fireEvent.touchStart(swipeSurface!, { touches: [{ clientX: 56, clientY: 200 }] });
    fireEvent.touchMove(swipeSurface!, { touches: [{ clientX: 236, clientY: 206 }], cancelable: true });
    fireEvent.touchEnd(swipeSurface!, { changedTouches: [{ clientX: 236, clientY: 206 }] });

    expect(await screen.findByTestId('terminal-session-drawer-row-remote:daemon:mac-studio::session:live-session')).toBeTruthy();
    expect(screen.getByTestId('terminal-session-drawer-host-mac-studio').textContent).toContain('1');
  });

  it('does not let endpointless Relay presence hide saved session catalog rows', async () => {
    const active = makeSession('active-other');
    active.bridgeHost = '100.66.1.90';
    active.bridgePort = 3333;
    active.daemonHostId = 'windows-pc';
    active.sessionName = 'powershell';
    active.title = 'powershell';
    const endpointlessRelayDevice = makeRelayDevice({
      hostId: 'mac-studio',
      includeDirectEndpoint: false,
      sessions: [],
    });
    endpointlessRelayDevice.daemon.endpoints = [];

    render(
      <TerminalPage
        sessions={[active]}
        activeSession={active}
        sessionGroups={[{
          id: 'daemon:mac-studio',
          name: 'Mac Studio',
          bridgeHost: '100.66.1.82',
          bridgePort: 3333,
          daemonHostId: 'mac-studio',
          terminalBackend: 'tmux',
          sessionNames: ['rcc'],
          lastOpenedAt: 1,
        }]}
        relayDevices={[endpointlessRelayDevice]}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    const swipeSurface = document.querySelector('[data-testid^="terminal-swipe-surface-"][data-swipe-enabled="true"]') as HTMLElement | null;
    expect(swipeSurface).toBeTruthy();
    fireEvent.touchStart(swipeSurface!, { touches: [{ clientX: 56, clientY: 200 }] });
    fireEvent.touchMove(swipeSurface!, { touches: [{ clientX: 236, clientY: 206 }], cancelable: true });
    fireEvent.touchEnd(swipeSurface!, { changedTouches: [{ clientX: 236, clientY: 206 }] });

    expect(await screen.findByText('rcc')).toBeTruthy();
    expect(screen.getByTestId('terminal-session-drawer-host-mac-studio').textContent).toContain('1');
  });

  it('does not let endpoint-only Relay presence hide saved session catalog rows', async () => {
    const active = makeSession('active-other');
    active.bridgeHost = '100.66.1.90';
    active.bridgePort = 3333;
    active.daemonHostId = 'windows-pc';
    active.sessionName = 'powershell';
    active.title = 'powershell';
    const onOpenDrawerRemoteSession = vi.fn();

    render(
      <TerminalPage
        sessions={[active]}
        activeSession={active}
        sessionGroups={[{
          id: 'daemon:mac-studio',
          name: 'Mac Studio',
          bridgeHost: '100.66.1.82',
          bridgePort: 3333,
          daemonHostId: 'mac-studio',
          terminalBackend: 'tmux',
          sessionNames: ['rcc'],
          lastOpenedAt: 1,
        }]}
        relayDevices={[makeRelayDevice({
          hostId: 'mac-studio',
          sessions: [],
        })]}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onOpenDrawerRemoteSession={onOpenDrawerRemoteSession}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    const swipeSurface = document.querySelector('[data-testid^="terminal-swipe-surface-"][data-swipe-enabled="true"]') as HTMLElement | null;
    expect(swipeSurface).toBeTruthy();
    fireEvent.touchStart(swipeSurface!, { touches: [{ clientX: 56, clientY: 200 }] });
    fireEvent.touchMove(swipeSurface!, { touches: [{ clientX: 236, clientY: 206 }], cancelable: true });
    fireEvent.touchEnd(swipeSurface!, { changedTouches: [{ clientX: 236, clientY: 206 }] });

    expect(await screen.findByText('rcc')).toBeTruthy();
    expect(screen.getByTestId('terminal-session-drawer-host-mac-studio').textContent).toContain('1');

    fireEvent.click(screen.getByText('rcc'));

    expect(onOpenDrawerRemoteSession).toHaveBeenCalledWith(
      expect.objectContaining({
        bridgeHost: '100.66.1.82',
        bridgePort: 3333,
        daemonHostId: 'mac-studio',
      }),
      'rcc',
    );
    expect(onOpenDrawerRemoteSession.mock.calls[0]?.[0]).not.toEqual(
      expect.objectContaining({
        transportMode: 'webrtc',
      }),
    );
  });

  it('does not enumerate disconnected stale relay daemon devices as empty drawer hosts', async () => {
    const directSession = makeSession('direct-rcc');
    directSession.bridgeHost = '100.66.1.82';
    directSession.bridgePort = 3333;
    directSession.daemonHostId = 'mac-studio';
    directSession.sessionName = 'rcc';
    directSession.title = 'rcc';

    render(
      <TerminalPage
        sessions={[directSession]}
        activeSession={directSession}
        sessionGroups={[{
          id: 'group-mac-studio',
          name: 'Mac Studio',
          bridgeHost: '100.66.1.82',
          bridgePort: 3333,
          daemonHostId: 'mac-studio',
          sessionNames: ['rcc'],
          lastOpenedAt: 1,
        }]}
        relayDevices={[
          makeRelayDevice({
            deviceId: 'rtc-device-1784267569532',
            deviceName: 'rtc-device-1784267569532',
            hostId: 'rtc-verify-1784267569532',
            includeDirectEndpoint: false,
            daemonConnected: false,
            sessions: ['agentpi', 'rcc', 'zterm'],
          }),
          makeRelayDevice({
            deviceId: 'mac-studio',
            deviceName: 'Mac Studio',
            hostId: 'mac-studio',
            includeDirectEndpoint: false,
            daemonConnected: false,
            sessions: ['rcc', 'zterm'],
          }),
          makeRelayDevice({
            deviceId: 'windows-pc',
            deviceName: 'Windows PC',
            hostId: 'windows-pc',
            includeDirectEndpoint: false,
            sessions: ['powershell'],
          }),
        ]}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    const swipeSurface = document.querySelector('[data-testid^="terminal-swipe-surface-"][data-swipe-enabled="true"]') as HTMLElement | null;
    expect(swipeSurface).toBeTruthy();
    fireEvent.touchStart(swipeSurface!, { touches: [{ clientX: 56, clientY: 200 }] });
    fireEvent.touchMove(swipeSurface!, { touches: [{ clientX: 236, clientY: 206 }], cancelable: true });
    fireEvent.touchEnd(swipeSurface!, { changedTouches: [{ clientX: 236, clientY: 206 }] });

    expect((await screen.findByTestId('terminal-session-drawer-host-mac-studio')).textContent).toContain('1');
    expect(screen.getByTestId('terminal-session-drawer-host-mac-studio').querySelector('span')?.style.background).toBe('var(--zterm-settings-success)');
    expect(screen.queryByTestId('terminal-session-drawer-host-rtc-verify-1784267569532')).toBeNull();
    expect(screen.queryByText('rtc-device-1784267569532')).toBeNull();
  });

  it('canonicalizes a connecting catalog row when its endpoint matches the online daemon', async () => {
    const connectingSession = makeSession('freehand-live');
    connectingSession.bridgeHost = '100.66.1.82';
    connectingSession.bridgePort = 3333;
    connectingSession.daemonHostId = 'mac-studio';
    connectingSession.sessionName = 'freehand';
    connectingSession.title = 'freehand';
    connectingSession.state = 'connecting';

    render(
      <TerminalPage
        sessions={[connectingSession]}
        activeSession={connectingSession}
        sessionGroups={[
          {
            id: 'group-old-daemon',
            name: 'daemon-Macstudio-old',
            bridgeHost: '100.66.1.82',
            bridgePort: 3333,
            daemonHostId: 'daemon-Macstudio-old',
            sessionNames: ['freehand'],
            lastOpenedAt: 1,
          },
          {
            id: 'group-mac-studio',
            name: 'Mac Studio',
            bridgeHost: '100.66.1.82',
            bridgePort: 3333,
            daemonHostId: 'mac-studio',
            sessionNames: ['rcc'],
            lastOpenedAt: 2,
          },
        ]}
        relayDevices={[
          makeRelayDevice({
            deviceId: 'mac-studio',
            deviceName: 'Mac Studio',
            hostId: 'mac-studio',
            endpointHost: '100.66.1.82',
            sessions: ['freehand', 'rcc'],
          }),
        ]}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    const swipeSurface = document.querySelector('[data-testid^="terminal-swipe-surface-"][data-swipe-enabled="true"]') as HTMLElement | null;
    expect(swipeSurface).toBeTruthy();
    fireEvent.touchStart(swipeSurface!, { touches: [{ clientX: 56, clientY: 200 }] });
    fireEvent.touchMove(swipeSurface!, { touches: [{ clientX: 236, clientY: 206 }], cancelable: true });
    fireEvent.touchEnd(swipeSurface!, { changedTouches: [{ clientX: 236, clientY: 206 }] });

    expect(screen.queryByTestId('terminal-session-drawer-host-daemon-Macstudio-old')).toBeNull();
    expect((await screen.findByTestId('terminal-session-drawer-host-mac-studio')).textContent).toContain('2');
    expect(screen.getByTestId('terminal-session-drawer-row-freehand-live')).toBeTruthy();
  });

  it('does not merge an rtc-only direct group when multiple Relay catalogs match', async () => {
    const directSession = makeSession('direct-rcc');
    directSession.bridgeHost = '100.66.1.82';
    directSession.bridgePort = 3333;
    directSession.sessionName = 'rcc';
    directSession.title = 'rcc';

    render(
      <TerminalPage
        sessions={[directSession]}
        activeSession={directSession}
        sessionGroups={[{
          id: 'group-direct-ambiguous',
          name: '100.66.1.82',
          bridgeHost: '100.66.1.82',
          bridgePort: 3333,
          sessionNames: ['rcc'],
          lastOpenedAt: 1,
        }]}
        relayDevices={[
          makeRelayDevice({ includeDirectEndpoint: false, sessions: ['rcc'] }),
          makeRelayDevice({
            deviceId: 'device-windows',
            deviceName: 'Windows PC',
            hostId: 'windows-pc',
            endpointHost: '100.66.1.90',
            includeDirectEndpoint: false,
            sessions: ['rcc'],
          }),
        ]}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    const swipeSurface = document.querySelector('[data-testid^="terminal-swipe-surface-"][data-swipe-enabled="true"]') as HTMLElement | null;
    expect(swipeSurface).toBeTruthy();
    fireEvent.touchStart(swipeSurface!, { touches: [{ clientX: 56, clientY: 200 }] });
    fireEvent.touchMove(swipeSurface!, { touches: [{ clientX: 236, clientY: 206 }], cancelable: true });
    fireEvent.touchEnd(swipeSurface!, { changedTouches: [{ clientX: 236, clientY: 206 }] });

    expect(await screen.findByTestId('terminal-session-drawer-host-100.66.1.82:3333')).toBeTruthy();
    expect(screen.getByTestId('terminal-session-drawer-host-mac-studio').textContent).toContain('1');
    expect(screen.getByTestId('terminal-session-drawer-host-windows-pc').textContent).toContain('1');
  });

  it('updates drawer identity when relay devices change under the memoized TerminalPage', async () => {
    const directSession = makeSession('direct-rcc');
    directSession.bridgeHost = '100.66.1.82';
    directSession.bridgePort = 3333;
    directSession.sessionName = 'rcc';
    directSession.title = 'rcc';

    const baseProps = {
      sessions: [directSession],
      activeSession: directSession,
      sessionGroups: [{
        id: 'group-direct-mac-studio',
        name: '100.66.1.82',
        bridgeHost: '100.66.1.82',
        bridgePort: 3333,
        sessionNames: ['rcc'],
        lastOpenedAt: 1,
      }],
      onSwitchSession: vi.fn(),
      onMoveSession: vi.fn(),
      onRenameSession: vi.fn(),
      onCloseSession: vi.fn(),
      onOpenConnections: vi.fn(),
      onOpenQuickTabPicker: vi.fn(),
      onResize: vi.fn(),
      onTerminalInput: vi.fn(),
      onTerminalViewportChange: vi.fn(),
      quickActions: [],
      shortcutActions: [],
      sessionDraft: '',
    };

    const { rerender } = render(
      <TerminalPage
        {...baseProps}
        relayDevices={[
          makeRelayDevice({ includeDirectEndpoint: false }),
          makeRelayDevice({
            deviceId: 'device-windows',
            deviceName: 'Windows PC',
            hostId: 'windows-pc',
            endpointHost: '100.66.1.90',
          }),
        ]}
      />,
    );
    const swipeSurface = document.querySelector('[data-testid^="terminal-swipe-surface-"][data-swipe-enabled="true"]') as HTMLElement | null;
    expect(swipeSurface).toBeTruthy();
    fireEvent.touchStart(swipeSurface!, { touches: [{ clientX: 56, clientY: 200 }] });
    fireEvent.touchMove(swipeSurface!, { touches: [{ clientX: 236, clientY: 206 }], cancelable: true });
    fireEvent.touchEnd(swipeSurface!, { changedTouches: [{ clientX: 236, clientY: 206 }] });
    expect(await screen.findByTestId('terminal-session-drawer-host-100.66.1.82:3333')).toBeTruthy();

    rerender(
      <TerminalPage
        {...baseProps}
        relayDevices={[
          makeRelayDevice({ sessions: ['rcc'] }),
          makeRelayDevice({
            deviceId: 'device-windows',
            deviceName: 'Windows PC',
            hostId: 'windows-pc',
            endpointHost: '100.66.1.90',
          }),
        ]}
      />,
    );

    expect((await screen.findByTestId('terminal-session-drawer-host-mac-studio')).textContent).toContain('1');
    expect(screen.queryByTestId('terminal-session-drawer-host-100.66.1.82:3333')).toBeNull();
  });

  it('canonicalizes an explicit stale daemon identity to the unique online Relay daemon', async () => {
    render(
      <TerminalPage
        sessions={[makeSession('drawer-anchor')]}
        activeSession={makeSession('drawer-anchor')}
        sessionGroups={[{
          id: 'stale-daemon-group',
          name: 'Mac Studio',
          bridgeHost: '100.66.1.82',
          bridgePort: 3333,
          daemonHostId: 'daemon-Macstu-old',
          sessionNames: ['rcc'],
          lastOpenedAt: 1,
        }]}
        relayDevices={[makeRelayDevice({ sessions: ['rcc'] })]}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    const swipeSurface = document.querySelector('[data-testid^="terminal-swipe-surface-"][data-swipe-enabled="true"]') as HTMLElement;
    fireEvent.touchStart(swipeSurface, { touches: [{ clientX: 56, clientY: 200 }] });
    fireEvent.touchMove(swipeSurface, {
      touches: [{ clientX: 236, clientY: 206 }],
      cancelable: true,
    });
    fireEvent.touchEnd(swipeSurface, { changedTouches: [{ clientX: 236, clientY: 206 }] });

    expect(screen.queryByTestId('terminal-session-drawer-host-daemon-Macstu-old')).toBeNull();
    expect((await screen.findByTestId('terminal-session-drawer-host-mac-studio')).textContent).toContain('1');
    expect(screen.getByTestId('terminal-session-drawer-row-remote:daemon:mac-studio::session:rcc')).toBeTruthy();
  });

  it('keeps a stale daemon identity separate from one same-name Relay catalog without endpoint evidence', async () => {
    render(
      <TerminalPage
        sessions={[makeSession('drawer-anchor')]}
        activeSession={makeSession('drawer-anchor')}
        sessionGroups={[{
          id: 'ambiguous-stale-group',
          name: '100.66.1.82',
          bridgeHost: '10.0.0.9',
          bridgePort: 3333,
          daemonHostId: 'daemon-ambiguous-old',
          sessionNames: ['rcc'],
          lastOpenedAt: 1,
        }]}
        relayDevices={[makeRelayDevice({ sessions: ['rcc'] })]}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    const swipeSurface = document.querySelector('[data-testid^="terminal-swipe-surface-"][data-swipe-enabled="true"]') as HTMLElement;
    fireEvent.touchStart(swipeSurface, { touches: [{ clientX: 56, clientY: 200 }] });
    fireEvent.touchMove(swipeSurface, {
      touches: [{ clientX: 236, clientY: 206 }],
      cancelable: true,
    });
    fireEvent.touchEnd(swipeSurface, { changedTouches: [{ clientX: 236, clientY: 206 }] });

    const staleHost = await screen.findByTestId('terminal-session-drawer-host-daemon-ambiguous-old');
    expect(staleHost).toBeTruthy();
    expect(screen.getByTestId('terminal-session-drawer-host-mac-studio').textContent).toContain('1');
    fireEvent.click(staleHost);
    expect(screen.getByTestId('terminal-session-drawer-row-remote:daemon:daemon-ambiguous-old::session:rcc')).toBeTruthy();
  });

  it('keeps mirror-fixed non-edge right pan from opening the session drawer', () => {
    const sessions = [makeSession('s1'), makeSession('s2')];
    const onSwitchSession = vi.fn();

    render(
      <TerminalPage
        sessions={sessions}
        activeSession={sessions[0]}
        terminalWidthMode="mirror-fixed"
        onSwitchSession={onSwitchSession}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    const swipeSurface = document.querySelector('[data-testid^="terminal-swipe-surface-"][data-swipe-enabled="true"]') as HTMLElement | null;
    expect(swipeSurface).toBeTruthy();
    const resolvedSwipeSurface = swipeSurface!;
    fireEvent.touchStart(resolvedSwipeSurface, { touches: [{ clientX: 88, clientY: 200 }] });
    fireEvent.touchMove(resolvedSwipeSurface, {
      touches: [{ clientX: 236, clientY: 206 }],
      cancelable: true,
    });
    fireEvent.touchEnd(resolvedSwipeSurface, { changedTouches: [{ clientX: 236, clientY: 206 }] });

    expect(screen.getByTestId('terminal-session-drawer').getAttribute('aria-hidden')).toBe('true');
    expect(onSwitchSession).not.toHaveBeenCalled();
  });

  it('opens projected remote-only sessions without refreshing on drawer entry', async () => {
    const sessions = [makeSession('s1')];
    sessions[0]!.daemonHostId = 'daemon-a';
    const onOpenDrawerRemoteSession = vi.fn();
    const relayEndpointCandidates = [{
      id: 'relay-rtc:daemon-a',
      kind: 'relay-rtc' as const,
      relayHostId: 'daemon-a',
      authRequired: true,
      lastSeenAt: '2026-07-17T00:00:00.000Z',
    }];

    render(
      <TerminalPage
        sessions={sessions}
        sessionGroups={[{
          id: 'daemon:daemon-a',
          name: 'Daemon A',
          bridgeHost: '100.127.23.27',
          bridgePort: 3333,
          daemonHostId: 'daemon-a',
          authToken: 'token-a',
          relayEndpointCandidates,
          sessionNames: ['tmux-s1', 'remote-beta'],
          lastOpenedAt: 1,
        }]}
        activeSession={sessions[0]}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onOpenDrawerRemoteSession={onOpenDrawerRemoteSession}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    const swipeSurface = document.querySelector('[data-testid^="terminal-swipe-surface-"][data-swipe-enabled="true"]') as HTMLElement | null;
    expect(swipeSurface).toBeTruthy();
    const resolvedSwipeSurface = swipeSurface!;
    fireEvent.touchStart(resolvedSwipeSurface, { touches: [{ clientX: 56, clientY: 200 }] });
    fireEvent.touchMove(resolvedSwipeSurface, {
      touches: [{ clientX: 236, clientY: 206 }],
      cancelable: true,
    });
    fireEvent.touchEnd(resolvedSwipeSurface, { changedTouches: [{ clientX: 236, clientY: 206 }] });

    expect(await screen.findByText('remote-beta')).toBeTruthy();
    fireEvent.click(await screen.findByTestId('terminal-session-drawer-select-remote:daemon:daemon-a::session:remote-beta'));

    expect(onOpenDrawerRemoteSession).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Daemon A',
        bridgeHost: '100.127.23.27',
        bridgePort: 3333,
        daemonHostId: 'daemon-a',
        relayHostId: 'daemon-a',
        authToken: 'token-a',
        relayEndpointCandidates,
        sessionNames: ['tmux-s1', 'remote-beta'],
      }),
      'remote-beta',
    );
  });

  it('keeps folder rows as normal expand/collapse and removes preview from the folder menu', async () => {
    const sessions = [makeSession('s1'), makeSession('s2')];
    sessions[0]!.daemonHostId = 'daemon-a';
    sessions[1]!.daemonHostId = 'daemon-a';
    const sessionGroups = [{
      id: 'daemon:daemon-a',
      name: 'Daemon A',
      bridgeHost: '100.127.23.27',
      bridgePort: 3333,
      daemonHostId: 'daemon-a',
      authToken: 'token-a',
      sessionNames: ['tmux-s1', 'tmux-s2'],
      sessionCwdByName: {
        'tmux-s1': '/Users/jason/projects/zterm',
        'tmux-s2': '/Users/jason/projects/zterm',
      },
      lastOpenedAt: 1,
    }];

    render(
      <TerminalPage
        sessions={sessions}
        sessionGroups={sessionGroups}
        activeSession={sessions[0]}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    const swipeSurface = document.querySelector('[data-testid^="terminal-swipe-surface-"][data-swipe-enabled="true"]') as HTMLElement;
    fireEvent.touchStart(swipeSurface, { touches: [{ clientX: 56, clientY: 200 }] });
    fireEvent.touchMove(swipeSurface, { touches: [{ clientX: 236, clientY: 206 }], cancelable: true });
    fireEvent.touchEnd(swipeSurface, { changedTouches: [{ clientX: 236, clientY: 206 }] });

    const folder = await screen.findByTestId('terminal-session-drawer-folder-button-/Users/jason/projects/zterm');
    fireEvent.contextMenu(folder, { clientX: 80, clientY: 160 });

    expect(screen.queryByRole('menuitem', { name: '预览' })).toBeNull();
    expect(screen.getByTestId('terminal-session-drawer').getAttribute('aria-hidden')).toBe('false');
    fireEvent.click(screen.getByRole('menuitem', { name: '取消' }));
    fireEvent.click(folder);
    expect(screen.queryByTestId('terminal-session-drawer-select-s1')).toBeNull();
    fireEvent.click(folder);
    expect(screen.getByTestId('terminal-session-drawer-select-s1')).toBeTruthy();
  });

  it('does not expose a folder preview entry for the fallback cwd group', async () => {
    const sessions = [makeSession('s1')];

    render(
      <TerminalPage
        sessions={sessions}
        sessionGroups={[]}
        activeSession={sessions[0]}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    const swipeSurface = document.querySelector('[data-testid^="terminal-swipe-surface-"][data-swipe-enabled="true"]') as HTMLElement;
    fireEvent.touchStart(swipeSurface, { touches: [{ clientX: 56, clientY: 200 }] });
    fireEvent.touchMove(swipeSurface, { touches: [{ clientX: 236, clientY: 206 }], cancelable: true });
    fireEvent.touchEnd(swipeSurface, { changedTouches: [{ clientX: 236, clientY: 206 }] });

    const folder = await screen.findByTestId('terminal-session-drawer-folder-button-cwd 未知');
    fireEvent.contextMenu(folder, { clientX: 80, clientY: 160 });

    expect(screen.queryByRole('menuitem', { name: '预览' })).toBeNull();
    expect(screen.getByTestId('terminal-session-drawer').getAttribute('aria-hidden')).toBe('false');
    fireEvent.click(screen.getByRole('menuitem', { name: '取消' }));
  });

  it('merges a legacy Herdr catalog row into the tmux row for one daemon/session', async () => {
    const sessions = [makeSession('s1')];
    sessions[0]!.daemonHostId = 'daemon-a';
    const onOpenDrawerRemoteSession = vi.fn();

    render(
      <TerminalPage
        sessions={sessions}
        sessionGroups={[
          {
            id: 'daemon:daemon-a',
            name: 'Daemon A',
            bridgeHost: '100.127.23.27',
            bridgePort: 3333,
            daemonHostId: 'daemon-a',
            terminalBackend: 'tmux',
            sessionNames: ['shared'],
            lastOpenedAt: 1,
          },
          {
            id: 'daemon:daemon-a::backend:herdr',
            name: 'Daemon A Herdr',
            bridgeHost: '100.127.23.27',
            bridgePort: 3333,
            daemonHostId: 'daemon-a',
            terminalBackend: 'herdr',
            sessionNames: ['shared'],
            lastOpenedAt: 2,
          },
        ]}
        activeSession={sessions[0]}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onOpenDrawerRemoteSession={onOpenDrawerRemoteSession}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    const drawer = screen.getByTestId('terminal-session-drawer');
    const edgeSurface = document.querySelector('[data-testid^="terminal-swipe-surface-"][data-swipe-enabled="true"]') as HTMLElement;
    fireEvent.touchStart(edgeSurface, { touches: [{ clientX: 4, clientY: 206 }] });
    fireEvent.touchMove(edgeSurface, {
      touches: [{ clientX: 236, clientY: 206 }],
      cancelable: true,
    });
    fireEvent.touchEnd(edgeSurface, { changedTouches: [{ clientX: 236, clientY: 206 }] });

    expect(drawer.getAttribute('aria-hidden')).toBe('false');
    expect(screen.getByTestId('terminal-session-drawer-select-remote:daemon:daemon-a::session:shared')).toBeTruthy();
    const row = await screen.findByTestId('terminal-session-drawer-select-remote:daemon:daemon-a::session:shared');
    fireEvent.click(row);

    expect(onOpenDrawerRemoteSession).toHaveBeenCalledWith(
      expect.objectContaining({
        terminalBackend: 'tmux',
        daemonHostId: 'daemon-a',
      }),
      'shared',
    );
  });

  it('passes the selected Rex backend and exact identity to the existing open owner', async () => {
    const anchor = makeSession('anchor');
    anchor.daemonHostId = 'daemon-other';
    const onOpenDrawerRemoteSession = vi.fn();

    render(
      <TerminalPage
        sessions={[anchor]}
        sessionGroups={[{
          id: 'daemon:daemon-a::backend:rex',
          name: 'Daemon A Rex',
          bridgeHost: '100.127.23.27',
          bridgePort: 3333,
          daemonHostId: 'daemon-a',
          terminalBackend: 'rex',
          sessionNames: ['shared'],
          sessionIdentityByName: { shared: 'rex:pane/a+b 雪' },
          lastOpenedAt: 1,
        }]}
        activeSession={anchor}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onOpenDrawerRemoteSession={onOpenDrawerRemoteSession}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    const edgeSurface = document.querySelector('[data-testid^="terminal-swipe-surface-"][data-swipe-enabled="true"]') as HTMLElement;
    fireEvent.touchStart(edgeSurface, { touches: [{ clientX: 4, clientY: 206 }] });
    fireEvent.touchMove(edgeSurface, { touches: [{ clientX: 236, clientY: 206 }], cancelable: true });
    fireEvent.touchEnd(edgeSurface, { changedTouches: [{ clientX: 236, clientY: 206 }] });

    const row = await screen.findByTestId('terminal-session-drawer-select-remote:daemon:daemon-a::backend:rex::session:shared');
    fireEvent.click(row);

    expect(onOpenDrawerRemoteSession).toHaveBeenCalledWith(
      expect.objectContaining({
        terminalBackend: 'rex',
        expectedSessionIdentity: 'rex:pane/a+b 雪',
        daemonHostId: 'daemon-a',
      }),
      'shared',
    );
  });

  it('projects a remote-only drawer session into the center viewport after materialization', async () => {
    const currentSession = makeSession('s1');
    currentSession.daemonHostId = 'daemon-a';
    currentSession.sessionName = 'tmux-s1';
    const openedSession = makeSession('remote-opened');
    openedSession.daemonHostId = 'daemon-a';
    openedSession.sessionName = 'remote-beta';
    openedSession.title = 'remote beta tab';
    openedSession.state = 'connecting';
    const onOpenDrawerRemoteSession = vi.fn(() => 'remote-opened');
    const baseProps = {
      sessionGroups: [{
        id: 'daemon:daemon-a',
        name: 'Daemon A',
        bridgeHost: '100.127.23.27',
        bridgePort: 3333,
        daemonHostId: 'daemon-a',
        authToken: 'token-a',
        sessionNames: ['tmux-s1', 'remote-beta'],
        lastOpenedAt: 1,
      }],
      onSwitchSession: vi.fn(),
      onMoveSession: vi.fn(),
      onRenameSession: vi.fn(),
      onCloseSession: vi.fn(),
      onOpenConnections: vi.fn(),
      onOpenQuickTabPicker: vi.fn(),
      onOpenDrawerRemoteSession,
      onResize: vi.fn(),
      onTerminalInput: vi.fn(),
      onTerminalViewportChange: vi.fn(),
      quickActions: [],
      shortcutActions: [],
      sessionDraft: '',
    };

    const { rerender } = render(
      <TerminalPage
        {...baseProps}
        sessions={[currentSession]}
        activeSession={currentSession}
      />,
    );

    const swipeSurface = document.querySelector('[data-testid^="terminal-swipe-surface-"][data-swipe-enabled="true"]') as HTMLElement | null;
    expect(swipeSurface).toBeTruthy();
    const resolvedSwipeSurface = swipeSurface!;
    fireEvent.touchStart(resolvedSwipeSurface, { touches: [{ clientX: 56, clientY: 200 }] });
    fireEvent.touchMove(resolvedSwipeSurface, {
      touches: [{ clientX: 236, clientY: 206 }],
      cancelable: true,
    });
    fireEvent.touchEnd(resolvedSwipeSurface, { changedTouches: [{ clientX: 236, clientY: 206 }] });

    fireEvent.click(await screen.findByTestId('terminal-session-drawer-select-remote:daemon:daemon-a::session:remote-beta'));
    expect(onOpenDrawerRemoteSession).toHaveBeenCalledTimes(1);

    rerender(
      <TerminalPage
        {...baseProps}
        sessions={[currentSession, openedSession]}
        activeSession={openedSession}
      />,
    );

    await waitFor(() => expect(screen.getByTestId('terminal-view-remote-opened')).toBeTruthy());
    expect(screen.queryByTestId('terminal-view-remote:daemon:daemon-a::session:remote-beta')).toBeNull();
  });

  it('routes remote-only drawer close to remote tmux session close instead of local open-tab close', async () => {
    const sessions = [makeSession('s1')];
    sessions[0]!.daemonHostId = 'daemon-a';
    const onCloseSession = vi.fn();
    const onCloseDrawerRemoteSession = vi.fn();

    render(
      <TerminalPage
        sessions={sessions}
        sessionGroups={[{
          id: 'daemon:daemon-a',
          name: 'Daemon A',
          bridgeHost: '100.127.23.27',
          bridgePort: 3333,
          daemonHostId: 'daemon-a',
          authToken: 'token-a',
          sessionNames: ['tmux-s1', 'remote-beta'],
          lastOpenedAt: 1,
        }]}
        activeSession={sessions[0]}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={onCloseSession}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onOpenDrawerRemoteSession={vi.fn()}
        onCloseDrawerRemoteSession={onCloseDrawerRemoteSession}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    const swipeSurface = document.querySelector('[data-testid^="terminal-swipe-surface-"][data-swipe-enabled="true"]') as HTMLElement | null;
    expect(swipeSurface).toBeTruthy();
    const resolvedSwipeSurface = swipeSurface!;
    fireEvent.touchStart(resolvedSwipeSurface, { touches: [{ clientX: 56, clientY: 200 }] });
    fireEvent.touchMove(resolvedSwipeSurface, {
      touches: [{ clientX: 236, clientY: 206 }],
      cancelable: true,
    });
    fireEvent.touchEnd(resolvedSwipeSurface, { changedTouches: [{ clientX: 236, clientY: 206 }] });

    await waitFor(() => expect(screen.getByText('remote-beta')).toBeTruthy());
    fireEvent.click(screen.getByTestId('terminal-session-drawer-more-remote:daemon:daemon-a::session:remote-beta'));
    fireEvent.click(screen.getByTestId('terminal-session-drawer-slot-menu-close'));
    fireEvent.click(await screen.findByTestId('zterm-dialog-confirm'));

    expect(onCloseSession).not.toHaveBeenCalled();
    expect(onCloseDrawerRemoteSession).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Daemon A',
        bridgeHost: '100.127.23.27',
        bridgePort: 3333,
        daemonHostId: 'daemon-a',
        relayHostId: 'daemon-a',
        authToken: 'token-a',
        sessionNames: ['tmux-s1', 'remote-beta'],
      }),
      'remote-beta',
    );
  });

  it('routes an opened drawer session close through local open-tab close without remote kill dialog', async () => {
    const sessions = [makeSession('s1')];
    sessions[0]!.daemonHostId = 'daemon-a';
    const onCloseSession = vi.fn();
    const onCloseDrawerRemoteSession = vi.fn();

    render(
      <TerminalPage
        sessions={sessions}
        sessionGroups={[{
          id: 'daemon:daemon-a',
          name: 'Daemon A',
          bridgeHost: '100.127.23.27',
          bridgePort: 3333,
          daemonHostId: 'daemon-a',
          authToken: 'token-a',
          sessionNames: ['tmux-s1', 'remote-beta'],
          lastOpenedAt: 1,
        }]}
        activeSession={sessions[0]}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={onCloseSession}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onOpenDrawerRemoteSession={vi.fn()}
        onCloseDrawerRemoteSession={onCloseDrawerRemoteSession}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    const swipeSurface = document.querySelector('[data-testid^="terminal-swipe-surface-"][data-swipe-enabled="true"]') as HTMLElement | null;
    expect(swipeSurface).toBeTruthy();
    fireEvent.touchStart(swipeSurface!, { touches: [{ clientX: 56, clientY: 200 }] });
    fireEvent.touchMove(swipeSurface!, {
      touches: [{ clientX: 236, clientY: 206 }],
      cancelable: true,
    });
    fireEvent.touchEnd(swipeSurface!, { changedTouches: [{ clientX: 236, clientY: 206 }] });

    await waitFor(() => expect(screen.getByText('tab-s1')).toBeTruthy());
    fireEvent.click(screen.getByTestId('terminal-session-drawer-more-s1'));
    fireEvent.click(screen.getByTestId('terminal-session-drawer-slot-menu-close'));

    expect(onCloseSession).toHaveBeenCalledWith('s1', 'terminal-session-drawer-close-button');
    expect(onCloseSession).toHaveBeenCalledTimes(1);
    expect(onCloseDrawerRemoteSession).not.toHaveBeenCalled();
    expect(screen.queryByTestId('zterm-dialog-confirm')).toBeNull();
  });

  it('does not remote-kill an opened daemon catalog drawer row through the close button', async () => {
    const sessions = [makeSession('s1')];
    sessions[0]!.daemonHostId = 'daemon-a';
    const onCloseSession = vi.fn();
    const onCloseDrawerRemoteSession = vi.fn(async () => undefined);

    render(
      <TerminalPage
        sessions={sessions}
        sessionGroups={[{
          id: 'daemon:daemon-a',
          name: 'Daemon A',
          bridgeHost: '100.127.23.27',
          bridgePort: 3333,
          daemonHostId: 'daemon-a',
          authToken: 'token-a',
          sessionNames: ['tmux-s1', 'remote-beta'],
          lastOpenedAt: 1,
        }]}
        activeSession={sessions[0]}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={onCloseSession}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onOpenDrawerRemoteSession={vi.fn()}
        onCloseDrawerRemoteSession={onCloseDrawerRemoteSession}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    const swipeSurface = document.querySelector('[data-testid^="terminal-swipe-surface-"][data-swipe-enabled="true"]') as HTMLElement | null;
    expect(swipeSurface).toBeTruthy();
    fireEvent.touchStart(swipeSurface!, { touches: [{ clientX: 56, clientY: 200 }] });
    fireEvent.touchMove(swipeSurface!, {
      touches: [{ clientX: 236, clientY: 206 }],
      cancelable: true,
    });
    fireEvent.touchEnd(swipeSurface!, { changedTouches: [{ clientX: 236, clientY: 206 }] });

    await waitFor(() => expect(screen.getByText('tab-s1')).toBeTruthy());
    fireEvent.click(screen.getByTestId('terminal-session-drawer-more-s1'));
    fireEvent.click(screen.getByTestId('terminal-session-drawer-slot-menu-close'));

    expect(onCloseSession).toHaveBeenCalledWith('s1', 'terminal-session-drawer-close-button');
    expect(onCloseDrawerRemoteSession).not.toHaveBeenCalled();
    expect(screen.queryByTestId('zterm-dialog-confirm')).toBeNull();
  });

  it('keeps remote kill failure explicit without closing the local tab as a fallback', async () => {
    const sessions = [makeSession('s1')];
    sessions[0]!.daemonHostId = 'daemon-a';
    const onCloseSession = vi.fn();
    const onCloseDrawerRemoteSession = vi.fn(async () => {
      throw new Error('remote kill failed');
    });
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    render(
      <TerminalPage
        sessions={sessions}
        sessionGroups={[{
          id: 'daemon:daemon-a',
          name: 'Daemon A',
          bridgeHost: '100.127.23.27',
          bridgePort: 3333,
          daemonHostId: 'daemon-a',
          authToken: 'token-a',
          sessionNames: ['tmux-s1', 'remote-beta'],
          lastOpenedAt: 1,
        }]}
        activeSession={sessions[0]}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={onCloseSession}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onOpenDrawerRemoteSession={vi.fn()}
        onCloseDrawerRemoteSession={onCloseDrawerRemoteSession}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    const swipeSurface = document.querySelector('[data-testid^="terminal-swipe-surface-"][data-swipe-enabled="true"]') as HTMLElement;
    fireEvent.touchStart(swipeSurface, { touches: [{ clientX: 56, clientY: 200 }] });
    fireEvent.touchMove(swipeSurface, {
      touches: [{ clientX: 236, clientY: 206 }],
      cancelable: true,
    });
    fireEvent.touchEnd(swipeSurface, { changedTouches: [{ clientX: 236, clientY: 206 }] });

    await waitFor(() => expect(screen.getByText('remote-beta')).toBeTruthy());
    fireEvent.click(screen.getByTestId('terminal-session-drawer-more-remote:daemon:daemon-a::session:remote-beta'));
    fireEvent.click(screen.getByTestId('terminal-session-drawer-slot-menu-close'));
    fireEvent.click(await screen.findByTestId('zterm-dialog-confirm'));

    await waitFor(() => expect(screen.getByTestId('zterm-dialog-message').textContent).toContain('无法关闭 remote-beta'));
    expect(screen.getByTestId('zterm-dialog-detail').textContent).toContain('remote kill failed');
    expect(consoleErrorSpy).toHaveBeenCalled();
    expect(onCloseSession).not.toHaveBeenCalled();
  });

  it('shows only daemon catalog sessions and hides stale opened tabs from the drawer', async () => {
    const sessions = [makeSession('live'), makeSession('stale')];
    sessions[0]!.daemonHostId = 'daemon-a';
    sessions[0]!.sessionName = 'live-main';
    sessions[0]!.title = 'live tab';
    sessions[1]!.daemonHostId = 'daemon-a';
    sessions[1]!.sessionName = 'stale-old';
    sessions[1]!.title = 'stale tab';
    const onSwitchSession = vi.fn();

    render(
      <TerminalPage
        sessions={sessions}
        sessionGroups={[{
          id: 'daemon:daemon-a',
          name: 'Daemon A',
          bridgeHost: '100.127.23.27',
          bridgePort: 3333,
          daemonHostId: 'daemon-a',
          authToken: 'token-a',
          sessionNames: ['live-main', 'remote-beta'],
          lastOpenedAt: 1,
        }]}
        activeSession={sessions[0]}
        onSwitchSession={onSwitchSession}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    const swipeSurface = document.querySelector('[data-testid^="terminal-swipe-surface-"][data-swipe-enabled="true"]') as HTMLElement | null;
    expect(swipeSurface).toBeTruthy();
    const resolvedSwipeSurface = swipeSurface!;
    fireEvent.touchStart(resolvedSwipeSurface, { touches: [{ clientX: 56, clientY: 200 }] });
    fireEvent.touchMove(resolvedSwipeSurface, {
      touches: [{ clientX: 236, clientY: 206 }],
      cancelable: true,
    });
    fireEvent.touchEnd(resolvedSwipeSurface, { changedTouches: [{ clientX: 236, clientY: 206 }] });

    await waitFor(() => expect(screen.getByTestId('terminal-session-drawer').getAttribute('aria-hidden')).toBe('false'));
    expect(screen.getByText('live tab')).toBeTruthy();
    expect(screen.getByText('remote-beta')).toBeTruthy();
    expect(screen.queryByText('stale tab')).toBeNull();
    expect(screen.queryByText('stale-old')).toBeNull();

    fireEvent.click(screen.getByText('live tab'));
    expect(onSwitchSession).toHaveBeenCalledWith('live');
  });

  it('keeps daemon-catalog cwd when relay directory refresh has names without cwd', async () => {
    const sessions = [makeSession('known')];
    sessions[0]!.daemonHostId = 'daemon-a';
    sessions[0]!.sessionName = 'known-main';
    render(
      <TerminalPage
        sessions={sessions}
        sessionGroups={[{
          id: 'daemon:daemon-a',
          name: 'Daemon A',
          bridgeHost: '100.66.1.82',
          bridgePort: 3333,
          daemonHostId: 'daemon-a',
          terminalBackend: 'tmux',
          sessionNames: ['known-main'],
          sessionCwdByName: { 'known-main': '/Volumes/extension/code/zterm' },
          lastOpenedAt: 1,
        }]}
        relayDevices={[makeRelayDevice({
          hostId: 'daemon-a',
          sessions: ['known-main'],
          sessionCwds: { 'known-main': undefined },
        })]}
        activeSession={sessions[0]}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    const swipeSurface = document.querySelector('[data-testid^="terminal-swipe-surface-"][data-swipe-enabled="true"]') as HTMLElement;
    fireEvent.touchStart(swipeSurface, { touches: [{ clientX: 56, clientY: 200 }] });
    fireEvent.touchMove(swipeSurface, {
      touches: [{ clientX: 236, clientY: 206 }],
      cancelable: true,
    });
    fireEvent.touchEnd(swipeSurface, { changedTouches: [{ clientX: 236, clientY: 206 }] });

    await waitFor(() => expect(screen.getByTestId('terminal-session-drawer-folder-button-/Volumes/extension/code/zterm')).toBeTruthy());
    expect(screen.getByTestId('terminal-session-drawer-folder-button-/Volumes/extension/code/zterm').textContent).toContain('zterm');
    expect(screen.queryByText('cwd 未知')).toBeNull();
  });

  it('does not select a session from the synthetic click after edge-opening the drawer', async () => {
    const sessions = [makeSession('active'), makeSession('other')];
    sessions[0]!.daemonHostId = 'daemon-a';
    sessions[0]!.sessionName = 'active-main';
    sessions[1]!.daemonHostId = 'daemon-a';
    sessions[1]!.sessionName = 'other-main';
    const onSwitchSession = vi.fn();

    render(
      <TerminalPage
        sessions={sessions}
        sessionGroups={[{
          id: 'daemon:daemon-a',
          name: 'Daemon A',
          bridgeHost: '100.127.23.27',
          bridgePort: 3333,
          daemonHostId: 'daemon-a',
          authToken: 'token-a',
          sessionNames: ['active-main', 'other-main'],
          lastOpenedAt: 1,
        }]}
        activeSession={sessions[0]}
        onSwitchSession={onSwitchSession}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    const swipeSurface = document.querySelector('[data-testid^="terminal-swipe-surface-"][data-swipe-enabled="true"]') as HTMLElement;
    fireEvent.touchStart(swipeSurface, { touches: [{ clientX: 56, clientY: 200 }] });
    fireEvent.touchMove(swipeSurface, {
      touches: [{ clientX: 236, clientY: 206 }],
      cancelable: true,
    });
    fireEvent.touchEnd(swipeSurface, { changedTouches: [{ clientX: 236, clientY: 206 }] });

    const otherRow = await screen.findByTestId('terminal-session-drawer-select-other');
    fireEvent.click(otherRow, { detail: 1 });
    expect(onSwitchSession).not.toHaveBeenCalled();

    fireEvent.touchStart(otherRow, {
      touches: [{ clientX: 120, clientY: 220 }],
    });
    fireEvent.touchEnd(otherRow, {
      changedTouches: [{ clientX: 120, clientY: 220 }],
    });
    fireEvent.click(otherRow, { detail: 1 });
    expect(onSwitchSession).toHaveBeenCalledWith('other');
    expect(onSwitchSession).toHaveBeenCalledTimes(1);
  });

  function swipeOpenPortraitDrawer() {
    const swipeSurface = document.querySelector('[data-testid^="terminal-swipe-surface-"][data-swipe-enabled="true"]') as HTMLElement;
    fireEvent.touchStart(swipeSurface, { touches: [{ clientX: 56, clientY: 200 }] });
    fireEvent.touchMove(swipeSurface, {
      touches: [{ clientX: 236, clientY: 206 }],
      cancelable: true,
    });
    fireEvent.touchEnd(swipeSurface, { changedTouches: [{ clientX: 236, clientY: 206 }] });
  }

  const visibilityFilterConfig: SessionDrawerFilterConfig = {
    version: 2,
    mode: 'only-master',
    hiddenSessionNames: [],
  };

  const visibilityCollab = {
    'zterm-3': { role: 'master' as const, displayName: 'Jenny' },
    'zterm-subagent-rw-ui-0906': { role: 'worker' as const, displayName: 'Alice' },
  };

  function renderVisibilityPage(options: {
    onCloseSession?: ComponentProps<typeof TerminalPageBase>['onCloseSession'];
    onCloseDrawerRemoteSession?: ComponentProps<typeof TerminalPageBase>['onCloseDrawerRemoteSession'];
    sessionDrawerFilterConfig?: SessionDrawerFilterConfig;
    onSessionDrawerFilterConfigChange?: ComponentProps<typeof TerminalPageBase>['onSessionDrawerFilterConfigChange'];
  } = {}) {
    const master = makeSession('master');
    master.daemonHostId = 'daemon-a';
    master.sessionName = 'zterm-3';
    master.title = 'master tab';
    const subagent = makeSession('sub');
    subagent.daemonHostId = 'daemon-a';
    subagent.sessionName = 'zterm-subagent-rw-ui-0906';
    subagent.title = 'subagent tab';
    const sessions = [master, subagent];
    const onCloseSession = options.onCloseSession || vi.fn();
    const onCloseDrawerRemoteSession = options.onCloseDrawerRemoteSession || vi.fn();
    const sessionGroups = [{
      id: 'daemon:daemon-a',
      name: 'Daemon A',
      bridgeHost: '100.127.23.27',
      bridgePort: 3333,
      daemonHostId: 'daemon-a',
      authToken: 'token-a',
      sessionNames: ['zterm-3', 'zterm-subagent-rw-ui-0906', 'OneStop-1'],
      lastOpenedAt: 1,
    }];
    const relayDevices = [makeRelayDevice({
      hostId: 'daemon-a',
      deviceName: 'Daemon A',
      sessions: ['zterm-3', 'zterm-subagent-rw-ui-0906', 'OneStop-1'],
      sessionCollab: visibilityCollab,
    })];
    return {
      sessions,
      sessionGroups,
      onCloseSession,
      onCloseDrawerRemoteSession,
      element: (
      <TerminalPage
        sessions={sessions}
        sessionGroups={sessionGroups}
        relayDevices={relayDevices}
        activeSession={master}
        sessionDrawerFilterConfig={options.sessionDrawerFilterConfig}
        onSessionDrawerFilterConfigChange={options.onSessionDrawerFilterConfigChange}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={onCloseSession}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onOpenDrawerRemoteSession={vi.fn()}
        onCloseDrawerRemoteSession={onCloseDrawerRemoteSession}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />
      ),
    };
  }

  function renderVisibilityFixture(options: {
    sessionDrawerFilterConfig?: SessionDrawerFilterConfig;
    onSessionDrawerFilterConfigChange?: ComponentProps<typeof TerminalPageBase>['onSessionDrawerFilterConfigChange'];
    onCloseSession?: ComponentProps<typeof TerminalPageBase>['onCloseSession'];
    onCloseDrawerRemoteSession?: ComponentProps<typeof TerminalPageBase>['onCloseDrawerRemoteSession'];
  } = {}) {
    const page = renderVisibilityPage(options);
    const view = render(page.element);
    return {
      ...page,
      rerender: (next: Parameters<typeof renderVisibilityPage>[0]) => {
        view.rerender(renderVisibilityPage(next).element);
      },
    };
  }

  function renderVisibilityPageOnly(options: {
    onCloseSession?: ComponentProps<typeof TerminalPageBase>['onCloseSession'];
    onCloseDrawerRemoteSession?: ComponentProps<typeof TerminalPageBase>['onCloseDrawerRemoteSession'];
    sessionDrawerFilterConfig?: SessionDrawerFilterConfig;
    onSessionDrawerFilterConfigChange?: ComponentProps<typeof TerminalPageBase>['onSessionDrawerFilterConfigChange'];
  } = {}) {
    const page = renderVisibilityPage(options);
    render(page.element);
    return page;
  }

  it('projects only-master drawer rows, hides worker rows, and keeps unclassified sessions visible', async () => {
    renderVisibilityFixture({
      sessionDrawerFilterConfig: visibilityFilterConfig,
    });
    swipeOpenPortraitDrawer();

    await waitFor(() => expect(screen.getByTestId('terminal-session-drawer-row-master')).toBeTruthy());
    expect(screen.queryByTestId('terminal-session-drawer-row-sub')).toBeNull();
    // A real session without a Collab projection stays visible with an explicit marker.
    expect(screen.getByTestId('terminal-session-drawer-row-remote:daemon:daemon-a::session:OneStop-1')).toBeTruthy();
    expect(screen.getByTestId('terminal-session-drawer-folder-unclassified-/Users/jason')).toBeTruthy();
    expect(screen.getByText('OneStop-1')).toBeTruthy();
    // 2 visible rows (master + unclassified) out of the 3 catalog sessions.
    expect(screen.getByTestId('terminal-session-drawer-count').textContent).toBe('显示 2 / 3 个会话');

    // Expanding other windows under the project folder reveals the worker row on demand.
    const expandOthers = screen.getByTestId('terminal-session-drawer-folder-expand-others-/Users/jason');
    expect(expandOthers.textContent).toContain('+1 窗口');
    fireEvent.click(expandOthers);
    expect(screen.getByTestId('terminal-session-drawer-row-sub')).toBeTruthy();
    expect(screen.getByTestId('terminal-session-drawer-row-remote:daemon:daemon-a::session:OneStop-1')).toBeTruthy();
  });

  it('drops a historical Collab role when the live catalog row carries none', async () => {
    // A session that was previously classified (master/worker) but now appears
    // in the live catalog without a collab projection must stay unclassified,
    // not resurrect the stale role under only-master / hide-worker.
    const master = makeSession('master');
    master.daemonHostId = 'daemon-a';
    master.sessionName = 'zterm-3';
    master.title = 'master tab';
    const subagent = makeSession('sub');
    subagent.daemonHostId = 'daemon-a';
    subagent.sessionName = 'zterm-subagent-rw-ui-0906';
    subagent.title = 'subagent tab';
    const sessions = [master, subagent];
    const sessionGroups = [{
      id: 'daemon:daemon-a',
      name: 'Daemon A',
      bridgeHost: '100.127.23.27',
      bridgePort: 3333,
      daemonHostId: 'daemon-a',
      authToken: 'token-a',
      sessionNames: ['zterm-3', 'zterm-subagent-rw-ui-0906', 'OneStop-1'],
      // Stale historical classification that the live catalog must override.
      sessionCollabByName: {
        'zterm-3': { role: 'master' as const, displayName: 'Jenny' },
        'zterm-subagent-rw-ui-0906': { role: 'worker' as const, displayName: 'Alice' },
      },
      lastOpenedAt: 1,
    }];
    const relayDevices = [makeRelayDevice({
      hostId: 'daemon-a',
      deviceName: 'Daemon A',
      sessions: ['zterm-3', 'zterm-subagent-rw-ui-0906', 'OneStop-1'],
      // Live catalog has no collab projection for these rows.
      sessionCollab: {},
    })];
    const view = render(
      <TerminalPage
        sessions={sessions}
        sessionGroups={sessionGroups}
        relayDevices={relayDevices}
        activeSession={master}
        sessionDrawerFilterConfig={{ version: 2, mode: 'only-master', hiddenSessionNames: [] }}
        onSessionDrawerFilterConfigChange={vi.fn()}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onOpenDrawerRemoteSession={vi.fn()}
        onCloseDrawerRemoteSession={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );
    swipeOpenPortraitDrawer();
    await waitFor(() => expect(
      screen.getByTestId('terminal-session-drawer-count').textContent,
    ).toBe('显示 3 / 3 个会话'));
    // The row survives, but the stale master projection must not resurrect.
    expect(screen.getByTestId('terminal-session-drawer-row-master')).toBeTruthy();
    expect(screen.getByTestId('terminal-session-drawer-collab-master').textContent).toBe('未识别');
    // Without any projection every real row is still visible as 未识别.
    expect(screen.getByTestId('terminal-session-drawer-folder-unclassified-/Users/jason')).toBeTruthy();
    view.unmount();
  });

  it('shows the truthful all-hidden empty state and count through the page', async () => {
    renderVisibilityFixture({
      sessionDrawerFilterConfig: {
        version: 2,
        mode: 'all',
        hiddenSessionNames: ['zterm-3', 'zterm-subagent-rw-ui-0906', 'OneStop-1'],
      },
    });
    swipeOpenPortraitDrawer();

    await waitFor(() => expect(screen.getByTestId('terminal-session-drawer-empty-hidden')).toBeTruthy());
    expect(screen.queryByTestId('terminal-session-drawer-empty-host')).toBeNull();
    expect(screen.getByTestId('terminal-session-drawer-empty-hidden').textContent)
      .toContain('所有 session 已隐藏');
    expect(screen.getByTestId('terminal-session-drawer-count').textContent).toBe('显示 0 / 3 个会话');
  });

  it('keeps host-scoped empty state truthful when another host holds the hidden names', async () => {
    render(
      <TerminalPage
        sessions={[makeSession('live')]}
        sessionGroups={[]}
        activeSession={makeSession('live')}
        sessionDrawerFilterConfig={{
          version: 2,
          mode: 'all',
          hiddenSessionNames: ['stale-hidden'],
        }}
        relayDevices={[
          makeRelayDevice({
            hostId: 'daemon-full',
            deviceName: 'Full Host',
            sessions: ['stale-hidden', 'zterm-visible'],
          }),
        ]}
        onSessionDrawerFilterConfigChange={vi.fn()}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );
    swipeOpenPortraitDrawer();

    // The stale hidden name lives in the global config, but the full host's
    // live catalog still has an unclassified visible row, so it must not be
    // reported as all sessions hidden.
    expect(await screen.findByTestId('terminal-session-drawer-row-remote:daemon:daemon-full::session:zterm-visible'))
      .toBeTruthy();
    expect(screen.queryByTestId('terminal-session-drawer-empty-hidden')).toBeNull();
    // The hidden name remains restorable from the tray.
    fireEvent.click(screen.getByTestId('terminal-session-drawer-hidden-tray-toggle'));
    expect(screen.getByTestId('terminal-session-drawer-restore-hidden-stale-hidden')).toBeTruthy();
  });

  it('shows a no-master notice and reveal control for a host with only workers', async () => {
    render(
      <TerminalPage
        sessions={[makeSession('live')]}
        sessionGroups={[]}
        activeSession={makeSession('live')}
        sessionDrawerFilterConfig={{
          version: 2,
          mode: 'only-master',
          hiddenSessionNames: [],
        }}
        relayDevices={[
          makeRelayDevice({
            hostId: 'daemon-master',
            deviceName: 'Master Host',
            sessions: ['zterm-master'],
            sessionCollab: { 'zterm-master': { role: 'master', displayName: 'Jenny' } },
          }),
          makeRelayDevice({
            hostId: 'daemon-workers',
            deviceName: 'Workers Host',
            sessions: ['zterm-1', 'zterm-2', 'zterm-3'],
            sessionCollab: {
              'zterm-1': { role: 'worker', displayName: 'Alice' },
              'zterm-2': { role: 'worker', displayName: 'Bob' },
              'zterm-3': { role: 'worker', displayName: 'Carol' },
            },
          }),
        ]}
        onSessionDrawerFilterConfigChange={vi.fn()}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );
    swipeOpenPortraitDrawer();

    const workersHost = await screen.findByTestId('terminal-session-drawer-host-daemon-workers');
    fireEvent.click(workersHost);
    expect(await screen.findByTestId('terminal-session-drawer-folder-no-master-/Users/jason')).toBeTruthy();
    expect(screen.getByTestId('terminal-session-drawer-folder-no-master-/Users/jason').textContent)
      .toContain('该项目无 master');
    expect(screen.getByTestId('terminal-session-drawer-folder-expand-others-/Users/jason').textContent)
      .toContain('+3 窗口');
    expect(screen.queryByTestId('terminal-session-drawer-empty-host')).toBeNull();
  });

  it('projects hide-worker drawer rows while keeping master and unclassified names', async () => {
    renderVisibilityFixture({
      sessionDrawerFilterConfig: {
        ...visibilityFilterConfig,
        mode: 'hide-worker',
      },
    });
    swipeOpenPortraitDrawer();

    await waitFor(() => expect(screen.getByTestId('terminal-session-drawer-row-master')).toBeTruthy());
    expect(screen.getByTestId('terminal-session-drawer-row-remote:daemon:daemon-a::session:OneStop-1')).toBeTruthy();
    expect(screen.queryByTestId('terminal-session-drawer-row-sub')).toBeNull();
  });

  it('keeps a filtered open tab in sessions and locally closeable without remote kill', async () => {
    const { sessions, onCloseSession, onCloseDrawerRemoteSession } = renderVisibilityPageOnly({
      sessionDrawerFilterConfig: visibilityFilterConfig,
    });
    expect(sessions.map((session) => session.id)).toEqual(['master', 'sub']);
    expect(screen.getByTestId('terminal-view-master')).toBeTruthy();

    swipeOpenPortraitDrawer();
    await waitFor(() => expect(screen.getByTestId('terminal-session-drawer-more-master')).toBeTruthy());
    fireEvent.click(screen.getByTestId('terminal-session-drawer-more-master'));
    fireEvent.click(screen.getByTestId('terminal-session-drawer-slot-menu-close'));

    expect(onCloseSession).toHaveBeenCalledWith('master', 'terminal-session-drawer-close-button');
    expect(onCloseSession).not.toHaveBeenCalledWith('sub', expect.anything());
    expect(onCloseDrawerRemoteSession).not.toHaveBeenCalled();
    expect(sessions.map((session) => session.id)).toEqual(['master', 'sub']);
  });

  it('keeps remote-id close owner and failure retention after visibility projection', async () => {
    const onCloseSession = vi.fn();
    const onCloseDrawerRemoteSession = vi.fn(async () => {
      throw new Error('remote kill failed');
    });
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    renderVisibilityPageOnly({
      onCloseSession,
      onCloseDrawerRemoteSession,
      sessionDrawerFilterConfig: {
        ...visibilityFilterConfig,
        mode: 'hide-worker',
      },
    });

    swipeOpenPortraitDrawer();
    await waitFor(() => expect(screen.getByText('OneStop-1')).toBeTruthy());
    fireEvent.click(screen.getByTestId('terminal-session-drawer-more-remote:daemon:daemon-a::session:OneStop-1'));
    fireEvent.click(screen.getByTestId('terminal-session-drawer-slot-menu-close'));
    fireEvent.click(await screen.findByTestId('zterm-dialog-confirm'));

    await waitFor(() => expect(screen.getByTestId('zterm-dialog-message').textContent).toContain('无法关闭 OneStop-1'));
    expect(onCloseDrawerRemoteSession).toHaveBeenCalledWith(
      expect.objectContaining({ sessionNames: ['OneStop-1', 'zterm-3', 'zterm-subagent-rw-ui-0906'] }),
      'OneStop-1',
    );
    expect(onCloseSession).not.toHaveBeenCalled();
    expect(screen.getByTestId('terminal-view-master')).toBeTruthy();
    expect(consoleErrorSpy).toHaveBeenCalled();
  });

  it('projects from the supplied filter config without reading session-drawer storage', async () => {
    localStorage.setItem(
      SESSION_DRAWER_FILTER_STORAGE_KEY,
      serializeSessionDrawerFilterConfig({
        version: 2,
        mode: 'all',
        hiddenSessionNames: [],
      }),
    );
    const getItemSpy = vi.spyOn(localStorage, 'getItem');

    renderVisibilityFixture({
      sessionDrawerFilterConfig: visibilityFilterConfig,
    });
    swipeOpenPortraitDrawer();

    await waitFor(() => expect(screen.getByTestId('terminal-session-drawer-row-master')).toBeTruthy());
    expect(screen.queryByTestId('terminal-session-drawer-row-sub')).toBeNull();
    expect(screen.getByText('OneStop-1')).toBeTruthy();
    expect(
      getItemSpy.mock.calls.some((call) => call[0] === SESSION_DRAWER_FILTER_STORAGE_KEY),
    ).toBe(false);
    getItemSpy.mockRestore();
  });

  it('hides an exact session name from the long-press menu and restores all hidden rows', async () => {
    const onSessionDrawerFilterConfigChange = vi.fn();
    renderVisibilityFixture({
      sessionDrawerFilterConfig: {
        ...visibilityFilterConfig,
        mode: 'all',
      },
      onSessionDrawerFilterConfigChange,
    });
    swipeOpenPortraitDrawer();

    await waitFor(() => expect(screen.getByTestId('terminal-session-drawer-row-master')).toBeTruthy());
    const masterRow = screen.getByTestId('terminal-session-drawer-row-master');
    fireEvent.contextMenu(masterRow, { clientX: 120, clientY: 220 });
    fireEvent.click(screen.getByTestId('terminal-session-drawer-slot-menu-hide'));

    expect(onSessionDrawerFilterConfigChange).toHaveBeenCalledWith(expect.objectContaining({
      hiddenSessionNames: ['zterm-3'],
    }));
  });

  it('shows restore-all only for hidden names and clears the hidden list', async () => {
    const onSessionDrawerFilterConfigChange = vi.fn();
    const { rerender } = render(
      <TerminalPage
        sessions={[makeSession('master')]}
        sessionGroups={[]}
        activeSession={makeSession('master')}
        sessionDrawerFilterConfig={{
          version: 2,
          mode: 'all',
          hiddenSessionNames: ['tmux-master'],
        }}
        onSessionDrawerFilterConfigChange={onSessionDrawerFilterConfigChange}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );
    swipeOpenPortraitDrawer();

    const restore = await screen.findByTestId('terminal-session-drawer-restore-hidden');
    fireEvent.click(restore);
    expect(onSessionDrawerFilterConfigChange).toHaveBeenCalledWith(expect.objectContaining({
      hiddenSessionNames: [],
    }));

    rerender(
      <TerminalPage
        sessions={[makeSession('master')]}
        sessionGroups={[]}
        activeSession={makeSession('master')}
        sessionDrawerFilterConfig={{
          version: 2,
          mode: 'all',
          hiddenSessionNames: [],
        }}
        onSessionDrawerFilterConfigChange={onSessionDrawerFilterConfigChange}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={vi.fn()}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );
    expect(screen.queryByTestId('terminal-session-drawer-restore-hidden')).toBeNull();
  });

  it('projects relay Collab roles onto drawer rows and restores one hidden session by name', async () => {
    const onSessionDrawerFilterConfigChange = vi.fn();
    const { rerender } = renderVisibilityFixture({
      sessionDrawerFilterConfig: {
        ...visibilityFilterConfig,
        mode: 'all',
      },
      onSessionDrawerFilterConfigChange,
    });
    swipeOpenPortraitDrawer();

    await waitFor(() => expect(screen.getByTestId('terminal-session-drawer-row-master')).toBeTruthy());
    const masterBadge = screen.getByTestId('terminal-session-drawer-collab-master');
    expect(masterBadge.textContent).toBe('Master');
    const workerBadge = screen.getByTestId('terminal-session-drawer-collab-sub');
    expect(workerBadge.textContent).toBe('Worker');
    expect(screen.getByTestId('terminal-session-drawer-collab-remote:daemon:daemon-a::session:OneStop-1').textContent)
      .toBe('未识别');

    fireEvent.click(screen.getByTestId('terminal-session-drawer-more-master'));
    fireEvent.click(screen.getByTestId('terminal-session-drawer-slot-menu-hide'));
    expect(onSessionDrawerFilterConfigChange).toHaveBeenCalledWith(expect.objectContaining({
      hiddenSessionNames: ['zterm-3'],
    }));

    rerender({
      sessionDrawerFilterConfig: {
        ...visibilityFilterConfig,
        mode: 'all',
        hiddenSessionNames: ['zterm-3', 'OneStop-1'],
      },
      onSessionDrawerFilterConfigChange,
    });
    expect(await screen.findByTestId('terminal-session-drawer-hidden-tray')).toBeTruthy();
    fireEvent.click(screen.getByTestId('terminal-session-drawer-hidden-tray-toggle'));
    fireEvent.click(screen.getByTestId('terminal-session-drawer-restore-hidden-zterm-3'));
    expect(onSessionDrawerFilterConfigChange).toHaveBeenCalledWith(expect.objectContaining({
      hiddenSessionNames: ['OneStop-1'],
    }));
  });
});

describe('resolveTerminalSessionGroupViewportSlots', () => {
  it('projects top into center without mutating the fixed slot map', () => {
    expect(resolveTerminalSessionGroupViewportSlots(
      { top: 's1', center: 's2', bottom: 's3' },
      'top',
    )).toEqual({
      top: null,
      center: 's1',
      bottom: 's2',
    });
  });

  it('projects bottom into center without mutating the fixed slot map', () => {
    expect(resolveTerminalSessionGroupViewportSlots(
      { top: 's1', center: 's2', bottom: 's3' },
      'bottom',
    )).toEqual({
      top: 's2',
      center: 's3',
      bottom: null,
    });
  });

  it('keeps fixed slots unchanged when the center slot is focused', () => {
    expect(resolveTerminalSessionGroupViewportSlots(
      { top: 's1', center: 's2', bottom: 's3' },
      'center',
    )).toEqual({
      top: 's1',
      center: 's2',
      bottom: 's3',
    });
  });
});

describe('resolveSessionGroupBoundaryProjection', () => {
  it('hides the before edge and shows only the after edge when focus is before', () => {
    expect(resolveSessionGroupBoundaryProjection(
      { before: 's1', center: 's2', after: 's3' },
      'before',
    )).toEqual({
      slots: {
        before: null,
        center: 's1',
        after: 's2',
      },
      visible: {
        before: false,
        after: true,
      },
    });
  });

  it('shows both edges when focus is center', () => {
    expect(resolveSessionGroupBoundaryProjection(
      { before: 's1', center: 's2', after: 's3' },
      'center',
    )).toEqual({
      slots: {
        before: 's1',
        center: 's2',
        after: 's3',
      },
      visible: {
        before: true,
        after: true,
      },
    });
  });

  it('shows only the before edge when focus is after', () => {
    expect(resolveSessionGroupBoundaryProjection(
      { before: 's1', center: 's2', after: 's3' },
      'after',
    )).toEqual({
      slots: {
        before: 's2',
        center: 's3',
        after: null,
      },
      visible: {
        before: true,
        after: false,
      },
    });
  });
});

describe('resolveTerminalSessionGroupViewportProjection', () => {
  it('hides the top peek when the top slot is focused', () => {
    expect(resolveTerminalSessionGroupViewportProjection(
      { top: 's1', center: 's2', bottom: 's3' },
      'top',
    )).toEqual({
      slots: {
        top: null,
        center: 's1',
        bottom: 's2',
      },
      visible: {
        top: false,
        bottom: true,
      },
    });
  });

  it('hides the bottom peek when the bottom slot is focused', () => {
    expect(resolveTerminalSessionGroupViewportProjection(
      { top: 's1', center: 's2', bottom: 's3' },
      'bottom',
    )).toEqual({
      slots: {
        top: 's2',
        center: 's3',
        bottom: null,
      },
      visible: {
        top: true,
        bottom: false,
      },
    });
  });

  it('keeps both peeks visible when the center slot is focused', () => {
    expect(resolveTerminalSessionGroupViewportProjection(
      { top: 's1', center: 's2', bottom: 's3' },
      'center',
    )).toEqual({
      slots: {
        top: 's1',
        center: 's2',
        bottom: 's3',
      },
      visible: {
        top: true,
        bottom: true,
      },
    });
  });
});

describe('resolveTerminalSessionGroupSlotReplacement', () => {
  it('replaces the currently focused bottom slot without changing top or center', () => {
    expect(resolveTerminalSessionGroupSlotReplacement(
      { top: 's1', center: 's2', bottom: 's3' },
      's4',
      'bottom',
    )).toEqual({
      top: 's1',
      center: 's2',
      bottom: 's4',
    });
  });

  it('replaces the currently focused top slot without changing center or bottom', () => {
    expect(resolveTerminalSessionGroupSlotReplacement(
      { top: 's1', center: 's2', bottom: 's3' },
      's4',
      'top',
    )).toEqual({
      top: 's4',
      center: 's2',
      bottom: 's3',
    });
  });

  it('moves an already assigned session into the target slot without duplicates', () => {
    expect(resolveTerminalSessionGroupSlotReplacement(
      { top: 's1', center: 's2', bottom: 's3' },
      's1',
      'bottom',
    )).toEqual({
      top: null,
      center: 's2',
      bottom: 's1',
    });
  });
});

describe('Herdr drawer create-close-theme', () => {
  beforeEach(() => {
    resetClientDebugSnapshotForTests();
  });
  afterEach(() => {
    cleanup();
    localStorage.clear();
    resetClientDebugSnapshotForTests();
  });

it('routes a Herdr remote drawer close through the typed backend target', async () => {
  const sessions = [makeSession('s1')];
  sessions[0]!.daemonHostId = 'daemon-a';
  sessions[0]!.terminalBackend = 'herdr';
  const onCloseDrawerRemoteSession = vi.fn();

  render(
    <TerminalPage
      sessions={sessions}
      sessionGroups={[{
        id: 'daemon:daemon-a::backend:herdr',
        name: 'Daemon A',
        bridgeHost: '100.127.23.27',
        bridgePort: 3333,
        daemonHostId: 'daemon-a',
        authToken: 'token-a',
        sessionNames: ['herdr-only'],
        lastOpenedAt: 1,
        terminalBackend: 'herdr',
      }]}
      activeSession={sessions[0]}
      onSwitchSession={vi.fn()}
      onMoveSession={vi.fn()}
      onRenameSession={vi.fn()}
      onCloseSession={vi.fn()}
      onOpenConnections={vi.fn()}
      onOpenQuickTabPicker={vi.fn()}
      onOpenDrawerRemoteSession={vi.fn()}
      onCloseDrawerRemoteSession={onCloseDrawerRemoteSession}
      onResize={vi.fn()}
      onTerminalInput={vi.fn()}
      onTerminalViewportChange={vi.fn()}
      quickActions={[]}
      shortcutActions={[]}
      sessionDraft=""
    />,
  );

  const swipeSurface = document.querySelector('[data-testid^="terminal-swipe-surface-"][data-swipe-enabled="true"]') as HTMLElement | null;
  expect(swipeSurface).toBeTruthy();
  const surface = swipeSurface!;
  fireEvent.touchStart(surface, { touches: [{ clientX: 56, clientY: 200 }] });
  fireEvent.touchMove(surface, {
    touches: [{ clientX: 236, clientY: 206 }],
    cancelable: true,
  });
  fireEvent.touchEnd(surface, { changedTouches: [{ clientX: 236, clientY: 206 }] });

  const herdrRow = await screen.findByTestId('terminal-session-drawer-row-remote:daemon:daemon-a::backend:herdr::session:herdr-only');
  await waitFor(() => expect(within(herdrRow).getByText('herdr-only')).toBeTruthy());
  fireEvent.click(screen.getByTestId('terminal-session-drawer-more-remote:daemon:daemon-a::backend:herdr::session:herdr-only'));
  fireEvent.click(screen.getByTestId('terminal-session-drawer-slot-menu-close'));
  fireEvent.click(await screen.findByTestId('zterm-dialog-confirm'));

  expect(onCloseDrawerRemoteSession).toHaveBeenCalledWith(
    expect.objectContaining({
      name: 'Daemon A',
      bridgeHost: '100.127.23.27',
      bridgePort: 3333,
      daemonHostId: 'daemon-a',
      terminalBackend: 'herdr',
    }),
    'herdr-only',
  );
});

describe('Rex drawer local close', () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  it('closes the local client tab for a Rex row without invoking remote close', async () => {
    const sessions = [makeSession('rex-session')];
    sessions[0]!.sessionName = 'shared';
    sessions[0]!.daemonHostId = 'daemon-a';
    sessions[0]!.terminalBackend = 'rex';
    sessions[0]!.expectedSessionIdentity = 'rex:pane/a';
    const onCloseSession = vi.fn();
    const onCloseDrawerRemoteSession = vi.fn();

    render(
      <TerminalPage
        sessions={sessions}
        sessionGroups={[{
          id: 'daemon:daemon-a::backend:rex',
          name: 'Daemon A',
          bridgeHost: '100.127.23.27',
          bridgePort: 3333,
          daemonHostId: 'daemon-a',
          sessionNames: ['shared', 'remote-rex'],
          sessionIdentityByName: { shared: 'rex:pane/a', 'remote-rex': 'rex:pane/b' },
          lastOpenedAt: 1,
          terminalBackend: 'rex',
        }]}
        activeSession={sessions[0]}
        onSwitchSession={vi.fn()}
        onMoveSession={vi.fn()}
        onRenameSession={vi.fn()}
        onCloseSession={onCloseSession}
        onOpenConnections={vi.fn()}
        onOpenQuickTabPicker={vi.fn()}
        onOpenDrawerRemoteSession={vi.fn()}
        onCloseDrawerRemoteSession={onCloseDrawerRemoteSession}
        onResize={vi.fn()}
        onTerminalInput={vi.fn()}
        onTerminalViewportChange={vi.fn()}
        quickActions={[]}
        shortcutActions={[]}
        sessionDraft=""
      />,
    );

    const swipeSurface = document.querySelector('[data-testid^="terminal-swipe-surface-"][data-swipe-enabled="true"]') as HTMLElement;
    expect(swipeSurface).toBeTruthy();
    fireEvent.touchStart(swipeSurface, { touches: [{ clientX: 56, clientY: 200 }] });
    fireEvent.touchMove(swipeSurface, { touches: [{ clientX: 236, clientY: 206 }], cancelable: true });
    fireEvent.touchEnd(swipeSurface, { changedTouches: [{ clientX: 236, clientY: 206 }] });

    await screen.findByTestId('terminal-session-drawer-row-rex-session');
    fireEvent.click(screen.getByTestId('terminal-session-drawer-more-remote:daemon:daemon-a::backend:rex::session:remote-rex'));
    expect(screen.queryByTestId('terminal-session-drawer-slot-menu-close')).toBeNull();
    fireEvent.click(screen.getByTestId('terminal-session-drawer-slot-menu-scrim'));
    fireEvent.click(screen.getByTestId('terminal-session-drawer-more-rex-session'));
    fireEvent.click(screen.getByTestId('terminal-session-drawer-slot-menu-close'));

    expect(onCloseSession).toHaveBeenCalledWith('rex-session', 'terminal-session-drawer-close-button');
    expect(onCloseDrawerRemoteSession).not.toHaveBeenCalled();
  });
});

it('surfaces the Herdr backend label in the close dialog and keeps the dialog on the shared theme tokens', async () => {
  const sessions = [makeSession('s1')];
  sessions[0]!.daemonHostId = 'daemon-a';
  sessions[0]!.terminalBackend = 'herdr';

  render(
    <TerminalPage
      sessions={sessions}
      sessionGroups={[{
        id: 'daemon:daemon-a::backend:herdr',
        name: 'Daemon A',
        bridgeHost: '100.127.23.27',
        bridgePort: 3333,
        daemonHostId: 'daemon-a',
        authToken: 'token-a',
        sessionNames: ['herdr-only'],
        lastOpenedAt: 1,
        terminalBackend: 'herdr',
      }]}
      activeSession={sessions[0]}
      onSwitchSession={vi.fn()}
      onMoveSession={vi.fn()}
      onRenameSession={vi.fn()}
      onCloseSession={vi.fn()}
      onOpenConnections={vi.fn()}
      onOpenQuickTabPicker={vi.fn()}
      onOpenDrawerRemoteSession={vi.fn()}
      onCloseDrawerRemoteSession={vi.fn()}
      onResize={vi.fn()}
      onTerminalInput={vi.fn()}
      onTerminalViewportChange={vi.fn()}
      quickActions={[]}
      shortcutActions={[]}
      sessionDraft=""
    />,
  );

  const swipeSurface = document.querySelector('[data-testid^="terminal-swipe-surface-"][data-swipe-enabled="true"]') as HTMLElement | null;
  expect(swipeSurface).toBeTruthy();
  const surface = swipeSurface!;
  fireEvent.touchStart(surface, { touches: [{ clientX: 56, clientY: 200 }] });
  fireEvent.touchMove(surface, {
    touches: [{ clientX: 236, clientY: 206 }],
    cancelable: true,
  });
  fireEvent.touchEnd(surface, { changedTouches: [{ clientX: 236, clientY: 206 }] });

  fireEvent.click(screen.getByTestId('terminal-session-drawer-more-remote:daemon:daemon-a::backend:herdr::session:herdr-only'));
  fireEvent.click(screen.getByTestId('terminal-session-drawer-slot-menu-close'));

  const dialog = await screen.findByTestId('zterm-dialog');
  const dialogMessage = screen.getByTestId('zterm-dialog-message').textContent || '';
  expect(dialogMessage).toContain('Herdr');
  expect(dialogMessage).toContain('herdr-only');
  expect(dialogMessage).toMatch(/Herdr session/);
  // Theme tokens are used (not bespoke hex / raw rgba).
  const dialogStyle = dialog.getAttribute('style') || '';
  expect(dialogStyle).toContain('var(--zterm-');
})
});
;
