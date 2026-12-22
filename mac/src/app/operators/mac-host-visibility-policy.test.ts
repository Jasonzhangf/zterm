import { describe, expect, it } from 'vitest';
import type { Host } from '@zterm/shared';
import {
  filterOnlineStreamableHosts,
  filterOnlineStreamableServers,
  MAC_HOST_LISTING_VISIBILITY_RULES,
  MAC_HOST_ONLINE_RULES,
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
  it('evaluates online status strictly without optimistic defaults', () => {
    expect(MAC_HOST_ONLINE_RULES.length).toBeGreaterThan(0);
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

  it('shows only hosts that are both online and stream-capable', () => {
    expect(MAC_HOST_LISTING_VISIBILITY_RULES.length).toBe(2);
    expect(resolveMacHostListingVisibility({ isOnline: true, supportsStream: true }).visible).toBe(true);
    expect(resolveMacHostListingVisibility({ isOnline: true, supportsStream: false }).visible).toBe(false);
    expect(resolveMacHostListingVisibility({ isOnline: false, supportsStream: true }).visible).toBe(false);
    expect(resolveMacHostListingVisibility({ isOnline: false, supportsStream: false }).visible).toBe(false);

    const onlineMac = makeHost({ id: 'mac-online', hostPlatform: 'darwin', tags: ['online'] });
    const offlineMac = makeHost({ id: 'mac-offline', hostPlatform: 'darwin', tags: ['offline'] });
    const unknownMac = makeHost({ id: 'mac-unknown', hostPlatform: 'darwin', tags: [] });
    const onlineLinux = makeHost({ id: 'linux-online', hostPlatform: 'linux', tags: ['online'] });
    const onlineLite = makeHost({ id: 'lite-online', hostPlatform: 'darwin', hostAppVersion: 'lite-0.1.6', tags: ['online', 'lite'] });
    const onlineLinuxWithStreamCap = makeHost({
      id: 'linux-stream',
      hostPlatform: 'linux',
      tags: ['online'],
      hostCapabilities: ['remote-window-stream'],
    });

    expect(resolveHostStreamCapable(onlineMac)).toBe(true);
    expect(resolveHostStreamCapable(onlineLinux)).toBe(false);
    expect(resolveHostStreamCapable(onlineLite)).toBe(false);
    expect(resolveHostStreamCapable(onlineLinuxWithStreamCap)).toBe(true);

    expect(filterOnlineStreamableHosts([
      onlineMac,
      offlineMac,
      unknownMac,
      onlineLinux,
      onlineLite,
      onlineLinuxWithStreamCap,
    ]).map((h) => h.id)).toEqual(['mac-online', 'linux-stream']);

    expect(filterOnlineStreamableServers([
      { id: 's1', isOnline: true, supportsStream: true },
      { id: 's2', isOnline: false, supportsStream: true },
      { id: 's3', isOnline: true, supportsStream: false },
      { id: 's4', isOnline: true, supportsStream: true },
    ], { s4: { mediaAvailable: false } }).map((s) => s.id)).toEqual(['s1']);
  });
});
