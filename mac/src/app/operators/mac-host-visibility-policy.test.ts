import { describe, expect, it } from 'vitest';
import type { Host } from '@zterm/shared';
import {
  filterOnlineStreamableHosts,
  filterOnlineStreamableServers,
  findMatchingServerDirectoryEntry,
  isLoopbackBridgeHost,
  isSelfOrLoopbackHost,
  MAC_HOST_LISTING_VISIBILITY_RULES,
  MAC_HOST_ONLINE_RULES,
  MAC_HOST_STREAM_CAPABILITY_RULES,
  resolveHostStreamCapable,
  resolveMacHostListingVisibility,
  resolveMacHostOnlineStatus,
} from './mac-host-visibility-policy';

function makeHost(overrides: Partial<Host> & { id: string }): Host {
  return {
    createdAt: 1,
    name: overrides.id,
    bridgeHost: '100.64.0.10',
    bridgePort: 3333,
    sessionName: 'main',
    authType: 'password',
    tags: [],
    pinned: false,
    ...overrides,
  };
}

describe('mac-host-visibility-policy', () => {
  it('evaluates online status strictly while recognizing loopback hosts', () => {
    expect(MAC_HOST_ONLINE_RULES.length).toBeGreaterThan(0);
    expect(MAC_HOST_STREAM_CAPABILITY_RULES.length).toBeGreaterThan(0);
    expect(isLoopbackBridgeHost('127.0.0.1')).toBe(true);
    expect(isLoopbackBridgeHost('localhost')).toBe(true);
    expect(isLoopbackBridgeHost('::1')).toBe(true);
    expect(isLoopbackBridgeHost('[::1]')).toBe(true);
    expect(isLoopbackBridgeHost('100.86.84.63')).toBe(false);
    expect(resolveMacHostOnlineStatus({
      hasRelayPresence: false,
      relayConnected: false,
      hasOnlineTag: false,
      hasOfflineTag: false,
      hasDirectoryOnline: false,
      directoryIsOnline: false,
      hasLiveSessions: false,
    })).toBe(false);
    expect(resolveMacHostOnlineStatus({
      isLoopback: true,
      hasRelayPresence: false,
      relayConnected: false,
      hasOnlineTag: false,
      hasOfflineTag: false,
      hasDirectoryOnline: false,
      directoryIsOnline: false,
      hasLiveSessions: false,
    })).toBe(true);
    expect(resolveMacHostOnlineStatus({
      refreshStatus: 'error',
      isLoopback: true,
      hasRelayPresence: false,
      relayConnected: false,
      hasOnlineTag: true,
      hasOfflineTag: false,
      hasDirectoryOnline: true,
      directoryIsOnline: true,
      hasLiveSessions: true,
    })).toBe(false);
    expect(resolveMacHostOnlineStatus({
      hasRelayPresence: true,
      relayConnected: false,
      hasOnlineTag: true,
      hasOfflineTag: false,
      hasDirectoryOnline: true,
      directoryIsOnline: true,
      hasLiveSessions: true,
    })).toBe(false);
    expect(resolveMacHostOnlineStatus({
      hasRelayPresence: false,
      relayConnected: false,
      hasOnlineTag: true,
      hasOfflineTag: false,
      hasDirectoryOnline: true,
      directoryIsOnline: false,
      hasLiveSessions: false,
    })).toBe(false);
    expect(resolveMacHostOnlineStatus({
      refreshStatus: 'ready',
      hasRelayPresence: false,
      relayConnected: false,
      hasOnlineTag: false,
      hasOfflineTag: true,
      hasDirectoryOnline: false,
      directoryIsOnline: false,
      hasLiveSessions: false,
    })).toBe(true);
  });

  it('shows only hosts that are both online and stream-capable across the live fleet', () => {
    expect(MAC_HOST_LISTING_VISIBILITY_RULES.length).toBe(2);
    expect(resolveMacHostListingVisibility({ isOnline: true, supportsStream: true }).visible).toBe(true);
    expect(resolveMacHostListingVisibility({ isOnline: true, supportsStream: false }).visible).toBe(false);
    expect(resolveMacHostListingVisibility({ isOnline: false, supportsStream: true }).visible).toBe(false);
    expect(resolveMacHostListingVisibility({ isOnline: false, supportsStream: false }).visible).toBe(false);

    const localHost = makeHost({ id: 'local', bridgeHost: '127.0.0.1', tags: [] });
    const macStudio = makeHost({ id: 'mac-studio', daemonHostId: 'mac-studio', bridgeHost: '100.66.1.82', hostPlatform: '', hostAppVersion: '0.1.6', tags: ['online'] });
    const macbookair = makeHost({ id: 'macbookair', bridgeHost: '100.86.84.63', hostPlatform: 'macOS arm64', tags: ['online'] });
    const jasonHwDesktop = makeHost({ id: 'jason-hw-desktop', bridgeHost: '100.75.122.121', hostPlatform: 'Windows x64', tags: ['online'] });
    const nodeWu = makeHost({ id: 'node-wu', bridgeHost: '100.90.124.7', hostPlatform: 'Windows x64', tags: ['online'] });
    const t2sHealthOn = makeHost({ id: 't2s-on', bridgeHost: '100.77.11.8', hostPlatform: 'linux', tags: ['online'] });
    const t2sHealthOff = makeHost({ id: 't2s-off', bridgeHost: '100.77.11.9', hostPlatform: '', tags: ['online'] });

    const z4pro = makeHost({ id: 'z4pro', hostPlatform: 'Debian 12', hostAppVersion: 'lite-0.1.6', tags: ['online', 'lite'] });
    const homewrt = makeHost({ id: 'homewrt', hostPlatform: 'OpenWrt 23.05', hostAppVersion: 'lite-0.1.6', tags: ['online', 'lite'] });
    const officewrt = makeHost({ id: 'officewrt', hostPlatform: 'OpenWrt 23.05', hostAppVersion: 'lite-0.1.6', tags: ['online', 'lite'] });
    const hkwrt = makeHost({ id: 'hkwrt', hostPlatform: 'OpenWrt 23.05', hostAppVersion: 'lite-0.1.6', tags: ['online', 'lite'] });
    const claw = makeHost({ id: 'claw', hostPlatform: 'Ubuntu 22.04 x64', hostAppVersion: 'lite-0.1.6', tags: ['online', 'lite'] });
    const hkVps = makeHost({ id: 'hk-vps', hostPlatform: 'Ubuntu 22.04 x64', hostAppVersion: 'lite-0.1.6', tags: ['online', 'lite'] });
    const coder2 = makeHost({ id: 'coder2', hostPlatform: 'Ubuntu 22.04 x64', hostAppVersion: '0.1.6', tags: ['online'] });
    const jasonAiDesktopOffline = makeHost({ id: 'Jason-AIDesktop', hostPlatform: 'Windows x64', tags: ['offline'] });
    const macbookAirOffline = makeHost({ id: 'MacBook Air', hostPlatform: 'macOS arm64', tags: ['offline'] });

    expect(resolveHostStreamCapable(localHost)).toBe(false);
    expect(isSelfOrLoopbackHost({ bridgeHost: '127.0.0.1' })).toBe(true);
    expect(isSelfOrLoopbackHost({ bridgeHost: '100.66.1.82', daemonHostId: 'mac-studio' }, { daemonHostId: 'mac-studio' })).toBe(true);
    expect(isSelfOrLoopbackHost({ bridgeHost: '100.86.84.63', daemonHostId: 'macbookair' }, { daemonHostId: 'mac-studio' })).toBe(false);
    expect(resolveHostStreamCapable(macStudio)).toBe(true);
    expect(resolveHostStreamCapable(macStudio, undefined, undefined, undefined, { daemonHostId: 'mac-studio' })).toBe(false);
    expect(resolveHostStreamCapable(macbookair)).toBe(true);
    expect(resolveHostStreamCapable(jasonHwDesktop)).toBe(true);
    expect(resolveHostStreamCapable(nodeWu)).toBe(true);
    expect(resolveHostStreamCapable(t2sHealthOn, undefined, true)).toBe(true);
    expect(resolveHostStreamCapable(t2sHealthOff, undefined, false)).toBe(false);
    expect(resolveHostStreamCapable(coder2)).toBe(false);
    expect(resolveHostStreamCapable(z4pro)).toBe(false);
    expect(resolveHostStreamCapable(homewrt)).toBe(false);

    const onlineLinuxWithStreamCap = makeHost({
      id: 'linux-stream',
      hostPlatform: 'linux',
      tags: ['online'],
      hostCapabilities: ['remote-window-stream'],
    });
    expect(resolveHostStreamCapable(onlineLinuxWithStreamCap)).toBe(true);

    const serverDir = [
      {
        id: 'dir-t2s-on',
        primaryHostId: 't2s-on',
        targetHost: '100.77.11.8',
        targetPort: 3333,
        platform: 'linux',
        supportsStream: true,
        healthMediaAvailable: true,
        isOnline: true,
      },
      {
        id: 'dir-t2s-off',
        primaryHostId: 't2s-off',
        targetHost: '100.77.11.9',
        targetPort: 3333,
        platform: '',
        supportsStream: false,
        healthMediaAvailable: false,
        isOnline: true,
      },
    ];

    expect(filterOnlineStreamableHosts([
      localHost,
      macStudio,
      macbookair,
      jasonHwDesktop,
      nodeWu,
      t2sHealthOn,
      t2sHealthOff,
      z4pro,
      homewrt,
      officewrt,
      hkwrt,
      claw,
      hkVps,
      coder2,
      jasonAiDesktopOffline,
      macbookAirOffline,
      onlineLinuxWithStreamCap,
    ], serverDir).map((h) => h.id)).toEqual([
      'mac-studio',
      'macbookair',
      'jason-hw-desktop',
      'node-wu',
      't2s-on',
      'linux-stream',
    ]);

    expect(filterOnlineStreamableServers([
      { id: 's1', isOnline: true, supportsStream: true, targetHost: '100.86.84.63', daemonHostId: 'macbookair' },
      { id: 's-self', isOnline: true, supportsStream: true, targetHost: '100.66.1.82', daemonHostId: 'mac-studio' },
      { id: 's-loop', isOnline: true, supportsStream: true, targetHost: '127.0.0.1' },
      { id: 's2', isOnline: false, supportsStream: true },
      { id: 's3', isOnline: true, supportsStream: false },
      { id: 's4', isOnline: true, supportsStream: true },
    ], { s4: { mediaAvailable: false }, 's-loop': { mediaAvailable: true } }, { daemonHostId: 'mac-studio' }).map((s) => s.id)).toEqual(['s1']);
  });

  it('prefers primary/daemon matches and keeps relay-connected hosts online over direct refresh errors', () => {
    expect(resolveMacHostOnlineStatus({
      refreshStatus: 'error',
      hasRelayPresence: true,
      relayConnected: true,
      hasOnlineTag: false,
      hasOfflineTag: false,
      hasDirectoryOnline: false,
      directoryIsOnline: false,
      hasLiveSessions: false,
    })).toBe(true);

    const studioHost = makeHost({
      id: 'mac-studio-host',
      name: 'Mac Studio',
      bridgeHost: '192.168.0.3',
      daemonHostId: 'mac-studio',
      relayHostId: 'mac-studio',
      tags: ['relay'],
    });
    const staleEntry = {
      id: '192.168.0.3:3333',
      targetHost: '192.168.0.3',
      targetPort: 3333,
      supportsStream: false,
      isOnline: false,
    };
    const canonicalEntry = {
      id: '192.168.0.3:3333::daemon:mac-studio',
      primaryHostId: 'mac-studio-host',
      daemonHostId: 'mac-studio',
      targetHost: '192.168.0.3',
      targetPort: 3333,
      supportsStream: true,
      isOnline: true,
    };
    expect(findMatchingServerDirectoryEntry(studioHost, [staleEntry, canonicalEntry])?.id).toBe(canonicalEntry.id);

    const hostWithoutPrimary = makeHost({
      id: 'other-studio-ref',
      name: 'Mac Studio',
      bridgeHost: '100.66.1.82',
      daemonHostId: 'mac-studio',
      tags: ['relay'],
    });
    expect(findMatchingServerDirectoryEntry(hostWithoutPrimary, [staleEntry, canonicalEntry])?.id).toBe(canonicalEntry.id);

    const liteByName = makeHost({ id: 'officewrt-legacy', name: 'officewrt | OpenWrt x86_64 | ash | lite-0.1.6', tags: ['relay', 'online'] });
    const liteVersionByName = makeHost({ id: 'z4pro-legacy', name: 'z4pro | Debian x64 | bash | lite-0.1.6', tags: ['relay', 'online'] });
    expect(resolveHostStreamCapable(liteByName)).toBe(false);
    expect(resolveHostStreamCapable(liteVersionByName)).toBe(false);
  });
});
