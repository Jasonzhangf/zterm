import { describe, expect, it } from 'vitest';
import {
  projectHostStreamCatalog,
  readRemoteStreamHistory,
  recordRemoteStreamHistory,
  resolveHostStreamCapability,
} from './stream-capability';

describe('stream-capability', () => {
  it.each([
    [{ available: false, targetCount: 1 }, 'unavailable', []],
    [{ available: true }, 'discoverable', ['readCatalog']],
    [{ available: true, loading: true, targetCount: 1 }, 'checking', []],
    [{ available: true, failed: true, targetCount: 1 }, 'failed', ['readCatalog']],
    [{ available: true, targetCount: 0 }, 'empty', ['readCatalog']],
    [{ available: true, targetCount: 1 }, 'ready', ['readCatalog', 'startStream']],
  ] as const)('derives allowed operations from the current catalog observation %j', (observation, state, operations) => {
    expect(projectHostStreamCatalog(observation)).toEqual({ state, availableOperations: operations });
  });

  it('gates streaming capability strictly on mediaAvailable, zterm-media app, or desktop platform', () => {
    expect(resolveHostStreamCapability({ platform: 'linux', daemonVersion: '0.1.6' })).toBe(false);
    expect(resolveHostStreamCapability({ platform: 'unknown', daemonVersion: '0.1.6' })).toBe(false);
    expect(resolveHostStreamCapability({ platform: 'darwin', daemonVersion: 'lite-0.1.6' })).toBe(false);
    expect(resolveHostStreamCapability({ platform: 'darwin', daemonVersion: '0.1.6' })).toBe(true);
    expect(resolveHostStreamCapability({ platform: 'win32', daemonVersion: '0.1.6' })).toBe(true);

    // Explicit /health mediaAvailable overrides platform heuristics in both directions
    expect(resolveHostStreamCapability({ platform: 'darwin', healthMediaAvailable: false })).toBe(false);
    expect(resolveHostStreamCapability({ platform: 'linux', healthMediaAvailable: true })).toBe(true);

    // Explicit Relay directory.apps zterm-media entry is authoritative
    expect(resolveHostStreamCapability({
      platform: 'linux',
      relayApps: [{ appId: 'zterm-media', status: 'online', capabilities: ['remote-window-stream'] }],
    })).toBe(true);
    expect(resolveHostStreamCapability({
      platform: 'darwin',
      relayApps: [{ appId: 'zterm-media', status: 'offline', capabilities: ['remote-window-stream'] }],
    })).toBe(false);
  });

  it('persists and deduplicates recent remote stream history entries', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
    };
    recordRemoteStreamHistory({ hostKey: 'mac-1', hostLabel: 'Mac Studio', targetId: 'display:1', targetTitle: '桌面', updatedAt: 100 }, storage);
    recordRemoteStreamHistory({ hostKey: 'mac-1', hostLabel: 'Mac Studio', targetId: 'app:2', targetTitle: 'Chrome', updatedAt: 200 }, storage);
    recordRemoteStreamHistory({ hostKey: 'mac-1', hostLabel: 'Mac Studio', targetId: 'display:1', targetTitle: '桌面', updatedAt: 300 }, storage);
    const list = readRemoteStreamHistory(storage);
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({ hostKey: 'mac-1', targetId: 'display:1', updatedAt: 300 });
    expect(list[1]).toMatchObject({ hostKey: 'mac-1', targetId: 'app:2', updatedAt: 200 });
  });
});
