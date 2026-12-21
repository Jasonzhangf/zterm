import { describe, expect, it } from 'vitest';
import {
  filterRelayDirectoryByAppId,
  normalizeRelayEndpointCandidates,
  normalizeRelayRegisteredApps,
  normalizeRelayTmuxSessionSnapshots,
  validateRelayDirectoryUpdatePayload,
  type RelayAccountDirectory,
} from './relay-directory';

describe('relay directory control payload contract', () => {
  it('accepts endpoint, route identity, heartbeat timestamp, and device session metadata', () => {
    expect(validateRelayDirectoryUpdatePayload({
      endpoints: [{
        id: 'lan:192.168.1.20:3333',
        kind: 'lan',
        host: '192.168.1.20',
        port: 3333,
        authToken: 'daemon-token',
        authRequired: true,
        lastSeenAt: '2026-07-28T07:00:00.000Z',
      }],
      sessions: [{
        name: 'main',
        collab: {
          role: 'ceo',
          displayName: 'Bob',
          agentState: 'idle',
        },
        updatedAt: '2026-07-28T07:00:00.000Z',
      }],
      publishedAt: '2026-07-28T07:00:00.000Z',
    })).toBe(true);
  });

  it('rejects terminal buffer data on the control chain', () => {
    expect(() => validateRelayDirectoryUpdatePayload({
      endpoints: [],
      sessions: [],
      publishedAt: '2026-07-28T07:00:00.000Z',
      bufferSync: {
        sessionId: 'main',
        lines: ['forbidden'],
      },
    })).toThrow('unknown control field: bufferSync');
  });

  it('rejects terminal payload hidden inside an endpoint candidate', () => {
    expect(() => validateRelayDirectoryUpdatePayload({
      endpoints: [{
        id: 'relay-rtc:mac-studio',
        kind: 'relay-rtc',
        relayHostId: 'mac-studio',
        authRequired: true,
        lastSeenAt: '2026-07-28T07:00:00.000Z',
        terminalData: 'forbidden',
      }],
      sessions: [],
      publishedAt: '2026-07-28T07:00:00.000Z',
    })).toThrow('unknown endpoint control field: terminalData');
  });
});


describe('relay directory validation edge contract (WASM circuit)', () => {
  it('rejects non-object payloads and non-array collections', () => {
    expect(() => validateRelayDirectoryUpdatePayload(null)).toThrow('relay directory update must be an object');
    expect(() => validateRelayDirectoryUpdatePayload([])).toThrow('relay directory update must be an object');
    expect(() => validateRelayDirectoryUpdatePayload({ endpoints: 'nope' }))
      .toThrow('relay directory endpoints must be an array');
    expect(() => validateRelayDirectoryUpdatePayload({ sessions: {} }))
      .toThrow('relay directory sessions must be an array');
    expect(() => validateRelayDirectoryUpdatePayload({ apps: 3 }))
      .toThrow('relay directory apps must be an array');
    expect(() => validateRelayDirectoryUpdatePayload({ publishedAt: '   ' }))
      .toThrow('relay directory publishedAt must be a non-empty string');
  });

  it('rejects malformed endpoint candidates with exact messages', () => {
    const base = { id: 'lan:1', kind: 'lan', authRequired: true, lastSeenAt: 'now' };
    expect(() => validateRelayDirectoryUpdatePayload({ endpoints: [{ ...base, id: ' ' }] }))
      .toThrow('endpoint candidate id is required');
    expect(() => validateRelayDirectoryUpdatePayload({ endpoints: [{ ...base, kind: 'carrier-pigeon' }] }))
      .toThrow('unsupported endpoint candidate kind: carrier-pigeon');
    expect(() => validateRelayDirectoryUpdatePayload({ endpoints: [{ ...base, authRequired: 'yes' }] }))
      .toThrow('endpoint candidate authRequired must be boolean');
    expect(() => validateRelayDirectoryUpdatePayload({ endpoints: [{ ...base, host: 42 }] }))
      .toThrow('endpoint candidate host must be string');
    expect(() => validateRelayDirectoryUpdatePayload({ endpoints: [{ ...base, port: 0 }] }))
      .toThrow('endpoint candidate port is invalid');
    expect(() => validateRelayDirectoryUpdatePayload({ endpoints: [{ ...base, port: 1.5 }] }))
      .toThrow('endpoint candidate port is invalid');
    expect(() => validateRelayDirectoryUpdatePayload({ endpoints: [{ ...base, port: 70_000 }] }))
      .toThrow('endpoint candidate port is invalid');
  });

  it('rejects malformed session collab and registered apps', () => {
    expect(() => validateRelayDirectoryUpdatePayload({
      sessions: [{ name: 'main', updatedAt: 'now', collab: { role: 'boss', displayName: 'A' } }],
    })).toThrow('unsupported session collab role: boss');
    expect(() => validateRelayDirectoryUpdatePayload({
      sessions: [{ name: 'main', updatedAt: 'now', collab: { role: 'ceo', displayName: ' ' } }],
    })).toThrow('session collab displayName is required');
    expect(() => validateRelayDirectoryUpdatePayload({
      sessions: [{ name: 'main', updatedAt: 'now', collab: { role: 'worker', displayName: 'A', extra: 1 } }],
    })).toThrow('unknown session collab control field: extra');
    const app = {
      appId: 'a', instanceId: 'i', version: '1.0.0', protocolVersion: 1,
      status: 'online', capabilities: ['x'], updatedAt: 'now',
    };
    expect(() => validateRelayDirectoryUpdatePayload({ apps: [{ ...app, protocolVersion: 0 }] }))
      .toThrow('registered app protocolVersion must be a positive integer');
    expect(() => validateRelayDirectoryUpdatePayload({ apps: [{ ...app, status: 'zombie' }] }))
      .toThrow('unsupported registered app status: zombie');
    expect(() => validateRelayDirectoryUpdatePayload({ apps: [{ ...app, capabilities: ['x', 1] }] }))
      .toThrow('registered app capabilities must be a string array');
    expect(() => validateRelayDirectoryUpdatePayload({ apps: [{ ...app, metadata: [] }] }))
      .toThrow('registered app metadata must be an object');
    expect(() => validateRelayDirectoryUpdatePayload({ apps: [app] })).not.toThrow();
  });
});

describe('relay directory normalizers (WASM circuit)', () => {
  it('normalizes, dedupes and filters endpoint candidates', () => {
    const result = normalizeRelayEndpointCandidates([
      null,
      { kind: 'unknown', host: 'h' },
      { id: ' lan:1 ', kind: 'lan', host: ' 192.168.1.2 ', port: 3333.9, authRequired: false },
      { id: 'lan:1', kind: 'lan', host: 'duplicate' },
      { kind: 'relay-rtc', host: ' ', wsUrl: ' wss://relay ', authToken: 'tok', port: 0.5 },
      { kind: 'ipv6' },
    ], '2026-12-21T00:00:00.000Z');
    expect(result).toEqual([
      {
        id: 'lan:1',
        kind: 'lan',
        host: '192.168.1.2',
        port: 3333,
        authRequired: false,
        lastSeenAt: '2026-12-21T00:00:00.000Z',
      },
      {
        id: 'relay-rtc:wss://relay',
        kind: 'relay-rtc',
        wsUrl: 'wss://relay',
        authToken: 'tok',
        authRequired: true,
        lastSeenAt: '2026-12-21T00:00:00.000Z',
      },
      {
        id: 'ipv6:',
        kind: 'ipv6',
        authRequired: true,
        lastSeenAt: '2026-12-21T00:00:00.000Z',
      },
    ]);
    expect(normalizeRelayEndpointCandidates('not-array', 'now')).toEqual([]);
  });

  it('normalizes tmux session snapshots and collab projections', () => {
    const result = normalizeRelayTmuxSessionSnapshots([
      { name: ' main ', cwd: '/repo', updatedAt: '2026-01-01T00:00:00Z' },
      { name: 'main', title: 'dup' },
      {
        name: 'worker',
        collab: { role: 'worker', displayName: ' Bob ', agentState: ' idle ' },
        updatedAt: '  ',
      },
      { name: 'bad-collab', collab: { role: 'boss', displayName: 'X' } },
      { name: '  ' },
    ], 'fallback-now');
    expect(result).toEqual([
      { name: 'main', cwd: '/repo', updatedAt: '2026-01-01T00:00:00Z' },
      {
        name: 'worker',
        collab: { role: 'worker', displayName: 'Bob', agentState: 'idle' },
        updatedAt: 'fallback-now',
      },
      { name: 'bad-collab', updatedAt: 'fallback-now' },
    ]);
  });

  it('normalizes registered apps with defaults and capability dedupe', () => {
    const result = normalizeRelayRegisteredApps([
      { appId: 'com.zterm', instanceId: 'i1' },
      { appId: 'com.zterm', instanceId: 'i1', version: '9.9.9' },
      {
        appId: ' com.zterm ',
        instanceId: ' i2 ',
        version: ' 1.2.3 ',
        protocolVersion: 2.7,
        status: 'busy',
        capabilities: [' a ', 'a', '', 'b'],
        metadata: { build: 7 },
        updatedAt: '2026-01-01T00:00:00Z',
      },
      { appId: 'only-app' },
      null,
      [],
    ], 'now');
    expect(result).toEqual([
      {
        appId: 'com.zterm',
        instanceId: 'i1',
        version: '0.0.0',
        protocolVersion: 1,
        status: 'online',
        capabilities: [],
        updatedAt: 'now',
      },
      {
        appId: 'com.zterm',
        instanceId: 'i2',
        version: '1.2.3',
        protocolVersion: 2,
        status: 'busy',
        capabilities: ['a', 'b'],
        metadata: { build: 7 },
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ]);
  });

  it('filters devices by app id while preserving unrelated daemon fields', () => {
    const directory = {
      schemaVersion: 1,
      user: { id: 'u1', username: 'fan' },
      devices: [
        {
          deviceId: 'd1',
          deviceName: 'Mac Studio',
          platform: 'macos',
          appVersion: '1.0.0',
          client: { connected: true, lastSeenAt: 'now' },
          daemon: {
            hostId: 'h1',
            version: '1.0.0',
            presence: { connected: true, lastSeenAt: 'now' },
            endpoints: [],
            sessions: [],
            apps: [
              { appId: 'com.zterm', instanceId: 'a', version: '1', protocolVersion: 1, status: 'online', capabilities: [], updatedAt: 'now' },
              { appId: 'other', instanceId: 'b', version: '1', protocolVersion: 1, status: 'online', capabilities: [], updatedAt: 'now' },
            ],
            lastPublishedAt: 'now',
          },
        },
        {
          deviceId: 'd2',
          deviceName: 'Idle',
          platform: 'linux',
          appVersion: '1.0.0',
          client: { connected: false, lastSeenAt: 'now' },
          daemon: null,
        },
      ],
      updatedAt: 'now',
    } satisfies RelayAccountDirectory;

    const filtered = filterRelayDirectoryByAppId(directory, ' com.zterm ');
    expect(filtered.devices).toHaveLength(1);
    expect(filtered.devices[0].deviceId).toBe('d1');
    expect(filtered.devices[0].daemon?.apps).toEqual([directory.devices[0].daemon?.apps?.[0]]);
    expect(filtered.user).toEqual({ id: 'u1', username: 'fan' });

    // Empty app id echoes the directory unchanged.
    expect(filterRelayDirectoryByAppId(directory, '  ')).toEqual(directory);
    expect(filterRelayDirectoryByAppId(directory, null)).toEqual(directory);
  });
});
