import { describe, expect, it } from 'vitest';
import {
  buildBridgeServerPresetIdentityId,
  type BridgeSettings,
  type Host,
} from '@zterm/shared';
import { filterOnlineStreamableHosts } from '../operators/mac-host-visibility-policy';
import {
  buildMacServerDirectorySessionKey,
  fetchMacServerDirectoryLiveSessionSnapshot,
  projectMacServerDirectory,
  resolveMacServerDirectoryOpenIntent,
} from './MacServerDirectory';

function makeSettings(): BridgeSettings {
  return {
    targetHost: '127.0.0.1',
    targetPort: 3333,
    targetAuthToken: 'token-a',
    signalUrl: '',
    turnServerUrl: '',
    turnUsername: '',
    turnCredential: '',
    transportMode: 'auto',
    terminalCacheLines: 2000,
    terminalThemeId: 'default',
    terminalWidthMode: 'mirror-fixed',
    shortcutSmartSort: true,
    defaultServerId: buildBridgeServerPresetIdentityId('127.0.0.1', 3333),
    servers: [
      {
        id: buildBridgeServerPresetIdentityId('127.0.0.1', 3333),
        name: 'Local daemon',
        targetHost: '127.0.0.1',
        targetPort: 3333,
        authToken: 'token-a',
      },
    ],
  } as BridgeSettings;
}

function makeHost(id: string, sessionName: string): Host {
  return {
    id,
    createdAt: 1,
    name: sessionName,
    bridgeHost: '127.0.0.1',
    bridgePort: 3333,
    sessionName,
    authToken: 'token-a',
    authType: 'password',
    tags: [],
    pinned: false,
  };
}

describe('MacServerDirectory projection', () => {
  it('groups saved hosts under shared server identity', () => {
    const projection = projectMacServerDirectory({
      bridgeSettings: makeSettings(),
      hosts: [makeHost('h-a', 'alpha'), makeHost('h-b', 'beta')],
    });

    expect(projection.servers).toHaveLength(1);
    expect(projection.servers[0].name).toBe('Local daemon');
    expect(projection.servers[0].sessions.map((session) => session.sessionName)).toEqual(['alpha', 'beta']);
    expect(projection.servers[0].sessions.every((session) => session.source === 'saved-host')).toBe(true);
  });

  it('projects live sessions under the owning server without requiring saved hosts', () => {
    const serverId = buildBridgeServerPresetIdentityId('127.0.0.1', 3333);
    const projection = projectMacServerDirectory({
      bridgeSettings: makeSettings(),
      hosts: [],
      liveSessions: [{ serverId, sessionNames: ['zterm_mac_goal_a', 'zterm_mac_goal_b'] }],
    });

    expect(projection.servers[0].sessions.map((session) => session.sessionName)).toEqual([
      'zterm_mac_goal_a',
      'zterm_mac_goal_b',
    ]);
    expect(projection.servers[0].sessions.every((session) => session.source === 'live')).toBe(true);
  });

  it('marks open sessions from explicit workspace keys but does not create or close tabs', () => {
    const serverId = buildBridgeServerPresetIdentityId('127.0.0.1', 3333);
    const projection = projectMacServerDirectory({
      bridgeSettings: makeSettings(),
      hosts: [makeHost('h-a', 'alpha')],
      liveSessions: [{ serverId, sessionNames: ['alpha', 'missing-from-hosts'] }],
      openSessionKeys: [buildMacServerDirectorySessionKey(serverId, 'alpha')],
    });

    const sessions = projection.servers[0].sessions;
    expect(sessions.find((session) => session.sessionName === 'alpha')?.isOpen).toBe(true);
    expect(sessions.find((session) => session.sessionName === 'missing-from-hosts')?.isOpen).toBe(false);
    expect(sessions.map((session) => session.sessionName)).toContain('missing-from-hosts');
  });

  it('refresh projection changes live sessions only and keeps already open unavailable sessions visible from saved hosts', () => {
    const serverId = buildBridgeServerPresetIdentityId('127.0.0.1', 3333);
    const first = projectMacServerDirectory({
      bridgeSettings: makeSettings(),
      hosts: [makeHost('h-a', 'alpha')],
      liveSessions: [{ serverId, sessionNames: ['alpha'] }],
      openSessionKeys: [buildMacServerDirectorySessionKey(serverId, 'alpha')],
    });
    const refreshed = projectMacServerDirectory({
      bridgeSettings: makeSettings(),
      hosts: [makeHost('h-a', 'alpha')],
      liveSessions: [{ serverId, sessionNames: [] }],
      openSessionKeys: [buildMacServerDirectorySessionKey(serverId, 'alpha')],
    });

    expect(first.servers[0].sessions.find((session) => session.sessionName === 'alpha')?.isOpen).toBe(true);
    expect(refreshed.servers[0].sessions.find((session) => session.sessionName === 'alpha')?.isOpen).toBe(true);
    expect(refreshed.servers[0].sessions.find((session) => session.sessionName === 'alpha')?.source).toBe('saved-host');
  });

  it('deduplicates duplicate endpoint aliases to one server identity', () => {
    const settings = makeSettings();
    const projection = projectMacServerDirectory({
      bridgeSettings: {
        ...settings,
        servers: [
          settings.servers[0],
          {
            id: buildBridgeServerPresetIdentityId('127.0.0.1', 3333),
            name: 'Duplicate local',
            targetHost: '127.0.0.1',
            targetPort: 3333,
          },
        ],
      },
      hosts: [makeHost('h-a', 'alpha')],
    });

    expect(projection.servers).toHaveLength(1);
    expect(projection.servers[0].sessions.map((session) => session.sessionName)).toEqual(['alpha']);
  });

  it('builds explicit open intents without mutating the projection', () => {
    const projection = projectMacServerDirectory({
      bridgeSettings: makeSettings(),
      hosts: [makeHost('h-a', 'alpha')],
    });
    const before = JSON.stringify(projection);
    const intent = resolveMacServerDirectoryOpenIntent(projection, projection.servers[0].id, 'alpha');

    expect(intent).toMatchObject({
      serverId: projection.servers[0].id,
      sessionName: 'alpha',
      persistedHostId: 'h-a',
      target: {
        bridgeHost: '127.0.0.1',
        bridgePort: 3333,
        sessionName: 'alpha',
        authToken: 'token-a',
      },
    });
    expect(JSON.stringify(projection)).toBe(before);
  });

  it('throws explicit errors for unknown server open intents', () => {
    const projection = projectMacServerDirectory({
      bridgeSettings: makeSettings(),
      hosts: [],
    });

    expect(() => resolveMacServerDirectoryOpenIntent(projection, 'missing', 'alpha')).toThrow('Unknown Mac server');
  });

  it('projects refresh status and error without dropping saved/open sessions', () => {
    const serverId = buildBridgeServerPresetIdentityId('127.0.0.1', 3333);
    const projection = projectMacServerDirectory({
      bridgeSettings: makeSettings(),
      hosts: [makeHost('h-a', 'alpha')],
      liveSessions: [{ serverId, sessionNames: [] }],
      openSessionKeys: [buildMacServerDirectorySessionKey(serverId, 'alpha')],
      refreshStates: {
        [serverId]: {
          status: 'error',
          error: 'daemon refused list-sessions',
          refreshedAt: 123,
        },
      },
    });

    expect(projection.servers[0].refreshState).toMatchObject({
      status: 'error',
      error: 'daemon refused list-sessions',
      refreshedAt: 123,
    });
    expect(projection.servers[0].sessions.map((session) => session.sessionName)).toEqual(['alpha']);
    expect(projection.servers[0].sessions[0].isOpen).toBe(true);
  });

  it('fetches one server live session snapshot through the injected daemon session fetcher', async () => {
    const serverId = buildBridgeServerPresetIdentityId('127.0.0.1', 3333);
    const snapshot = await fetchMacServerDirectoryLiveSessionSnapshot(
      {
        id: serverId,
        name: 'Local daemon',
        endpointLabel: '127.0.0.1:3333',
        daemonLabel: '127.0.0.1',
        targetHost: '127.0.0.1',
        targetPort: 3333,
        authToken: 'token-a',
        sessions: [],
      },
      async (target) => {
        expect(target).toEqual({
          bridgeHost: '127.0.0.1',
          bridgePort: 3333,
          authToken: 'token-a',
        });
        return ['beta', 'alpha', 'alpha', '   '];
      },
    );

    expect(snapshot).toEqual({
      serverId,
      sessionNames: ['alpha', 'beta'],
    });
  });

  it('fails refresh explicitly when a server target has no auth token', async () => {
    const serverId = buildBridgeServerPresetIdentityId('127.0.0.1', 3333);
    await expect(fetchMacServerDirectoryLiveSessionSnapshot(
      {
        id: serverId,
        name: 'Local daemon',
        endpointLabel: '127.0.0.1:3333',
        daemonLabel: '127.0.0.1',
        targetHost: '127.0.0.1',
        targetPort: 3333,
        sessions: [],
      },
      async () => ['alpha'],
    )).rejects.toMatchObject({ message: expect.stringContaining('auth token') });
  });

  it('folds legacy ip:port presets into daemon-backed servers so Mac Studio and desktop peers stay visible', () => {
    const makeFleetHost = (overrides: Partial<Host> & { id: string; name: string; bridgeHost: string }): Host => ({
      createdAt: 1,
      bridgePort: 3333,
      sessionName: 'main',
      authType: 'password',
      tags: ['relay', 'online'],
      pinned: false,
      ...overrides,
    });
    const hosts: Host[] = [
      makeFleetHost({ id: 'local-1', name: 'zterm saved', bridgeHost: '127.0.0.1', tags: [] }),
      makeFleetHost({
        id: 'mac-studio-host',
        name: 'Mac Studio',
        bridgeHost: '192.168.0.3',
        daemonHostId: 'mac-studio',
        relayHostId: 'mac-studio',
        relayDeviceId: 'mac-studio',
        tailscaleHost: '100.66.1.82',
        tags: ['relay'],
      }),
      makeFleetHost({
        id: 'mba-host',
        name: 'macbookair | macOS arm64 | tmux | 0.1.6',
        bridgeHost: '192.168.99.214',
        daemonHostId: 'macbookair',
        relayHostId: 'macbookair',
        relayDeviceId: 'macbookair',
        tailscaleHost: '100.86.84.63',
        tags: ['relay'],
      }),
      makeFleetHost({
        id: 'hw-host',
        name: 'jason-hw-desktop | Windows x64 | PowerShell | 0.1.6',
        bridgeHost: '192.168.99.120',
        daemonHostId: 'jason-hw-desktop',
        relayHostId: 'jason-hw-desktop',
        relayDeviceId: 'jason-hw-desktop',
        tailscaleHost: '100.75.122.121',
        tags: ['relay'],
      }),
      makeFleetHost({
        id: 'node-wu-host',
        name: 'node-wu | Windows x64 | PowerShell | 0.1.6',
        bridgeHost: '100.90.124.7',
        daemonHostId: 'node-wu',
        relayHostId: 'node-wu',
        relayDeviceId: 'node-wu',
        tailscaleHost: '100.90.124.7',
        tags: ['relay', 'online'],
      }),
      makeFleetHost({
        id: 'ai-desktop-host',
        name: 'Jason-AIDesktop | Windows x64 | PowerShell | 0.1.6',
        bridgeHost: '192.168.0.50',
        daemonHostId: 'jason-aidesktop',
        relayHostId: 'jason-aidesktop',
        relayDeviceId: 'jason-aidesktop',
        tailscaleHost: '100.84.191.118',
        tags: ['relay', 'online'],
      }),
      makeFleetHost({
        id: 'officewrt-host',
        name: 'officewrt | OpenWrt x86_64 | ash | lite-0.1.6',
        bridgeHost: '192.168.100.42',
        daemonHostId: 'officewrt',
        relayHostId: 'officewrt',
        relayDeviceId: 'officewrt',
        tailscaleHost: '100.97.215.80',
        tags: ['relay', 'online'],
      }),
      makeFleetHost({
        id: 'homewrt-host',
        name: 'homewrt | OpenWrt x86_64 | ash | lite-0.1.6',
        bridgeHost: '192.168.1.133',
        daemonHostId: 'homewrt',
        relayHostId: 'homewrt',
        relayDeviceId: 'homewrt',
        tailscaleHost: '100.75.72.47',
        tags: ['relay', 'online'],
      }),
      makeFleetHost({
        id: 'z4pro-host',
        name: 'z4pro | Debian x64 | bash | lite-0.1.6',
        bridgeHost: '192.168.99.163',
        daemonHostId: 'z4pro',
        relayHostId: 'z4pro',
        relayDeviceId: 'z4pro',
        tailscaleHost: '100.79.203.3',
        tags: ['relay', 'online'],
      }),
      makeFleetHost({
        id: 'claw-host',
        name: 'claw | Ubuntu 24.04 x64 | bash | lite-0.1.6',
        bridgeHost: '10.1.0.8',
        daemonHostId: 'claw',
        relayHostId: 'claw',
        relayDeviceId: 'claw',
        tailscaleHost: '100.124.49.106',
        tags: ['relay', 'online'],
      }),
      makeFleetHost({
        id: 'hk-vps-host',
        name: 'hk-vps | Ubuntu 22.04 x64 | bash | lite-0.1.6',
        bridgeHost: '100.96.89.87',
        daemonHostId: 'hk-vps',
        relayHostId: 'hk-vps',
        relayDeviceId: 'hk-vps',
        tailscaleHost: '100.96.89.87',
        tags: ['relay', 'online'],
      }),
    ];
    const settings = {
      ...makeSettings(),
      servers: [
        { id: '192.168.0.3:3333', name: 'Mac Studio', targetHost: '192.168.0.3', targetPort: 3333 },
        { id: '100.66.1.82:3333', name: 'Mac Studio', targetHost: '100.66.1.82', targetPort: 3333 },
        { id: '192.168.99.214:3333', name: 'macbookair', targetHost: '192.168.99.214', targetPort: 3333 },
        { id: '192.168.99.120:3333', name: 'jason-hw-desktop', targetHost: '192.168.99.120', targetPort: 3333 },
      ],
    } as BridgeSettings;
    const relayDevices = [
      {
        deviceId: 'mac-studio',
        deviceName: 'Mac Studio',
        platform: 'darwin',
        appVersion: '0.1.6',
        daemon: {
          hostId: 'mac-studio',
          version: '0.1.6',
          presence: { connected: true },
          sessions: [{ name: 'main' }],
          endpoints: [
            { kind: 'lan', host: '192.168.0.3', port: 3333 },
            { kind: 'tailscale', host: '100.66.1.82', port: 3333 },
          ],
          apps: [{ appId: 'zterm-media', status: 'online', capabilities: ['remote-window-stream'] }],
        },
      },
      {
        deviceId: 'macbookair',
        deviceName: 'macbookair | macOS arm64 | tmux | 0.1.6',
        platform: 'darwin',
        appVersion: '0.1.6',
        daemon: {
          hostId: 'macbookair',
          version: '0.1.6',
          presence: { connected: true },
          sessions: [{ name: 'main' }],
          endpoints: [{ kind: 'lan', host: '192.168.99.214', port: 3333 }],
          apps: [{ appId: 'zterm-media', status: 'online', capabilities: ['remote-window-stream'] }],
        },
      },
      {
        deviceId: 'jason-hw-desktop',
        deviceName: 'jason-hw-desktop | Windows x64 | PowerShell | 0.1.6',
        platform: 'win32',
        appVersion: '0.1.6',
        daemon: {
          hostId: 'jason-hw-desktop',
          version: '0.1.6',
          presence: { connected: true },
          sessions: [{ name: 'main' }],
          endpoints: [{ kind: 'lan', host: '192.168.99.120', port: 3333 }],
          apps: [{ appId: 'zterm-media', status: 'online', capabilities: ['remote-window-stream'] }],
        },
      },
      {
        deviceId: 'node-wu',
        deviceName: 'node-wu | Windows x64 | PowerShell | 0.1.6',
        platform: 'win32',
        appVersion: '0.1.6',
        daemon: {
          hostId: 'node-wu',
          version: '0.1.6',
          presence: { connected: true },
          sessions: [{ name: 'main' }],
          endpoints: [{ kind: 'tailscale', host: '100.90.124.7', port: 3333 }],
        },
      },
      {
        deviceId: 'jason-aidesktop',
        deviceName: 'Jason-AIDesktop | Windows x64 | PowerShell | 0.1.6',
        platform: 'win32',
        appVersion: '0.1.6',
        daemon: {
          hostId: 'jason-aidesktop',
          version: '0.1.6',
          presence: { connected: false },
          sessions: [],
          endpoints: [{ kind: 'lan', host: '192.168.0.50', port: 3333 }],
        },
      },
    ] as any;
    const projectionOnMba = projectMacServerDirectory({
      bridgeSettings: settings,
      hosts,
      relayDevices,
      localSelfIdentity: { daemonHostId: 'macbookair' },
    });
    const studioEntries = projectionOnMba.servers.filter(
      (s) => s.name === 'Mac Studio' || s.daemonHostId === 'mac-studio' || s.targetHost === '192.168.0.3' || s.targetHost === '100.66.1.82',
    );
    expect(studioEntries).toHaveLength(1);
    expect(studioEntries[0].isOnline).toBe(true);
    expect(studioEntries[0].supportsStream).toBe(true);

    expect(
      filterOnlineStreamableHosts(hosts, projectionOnMba.servers, { daemonHostId: 'macbookair' }).map((h) => h.id),
    ).toEqual([
      'mac-studio-host',
      'hw-host',
      'node-wu-host',
    ]);

    const projectionOnStudio = projectMacServerDirectory({
      bridgeSettings: settings,
      hosts,
      relayDevices,
      localSelfIdentity: { daemonHostId: 'mac-studio' },
    });
    expect(
      filterOnlineStreamableHosts(hosts, projectionOnStudio.servers, { daemonHostId: 'mac-studio' }).map((h) => h.id),
    ).toEqual([
      'mba-host',
      'hw-host',
      'node-wu-host',
    ]);
  });
});
