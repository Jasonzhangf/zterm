// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  connectTraversalRelayDevicesStream,
  getDefaultTraversalRelayBaseUrl,
  migrateTraversalRelayAccountIdentityIfNeeded,
  normalizeTraversalRelayBaseUrl,
  readTraversalRelayAccountState,
  resolveTraversalRelayBaseUrl,
  traversalRelayLogin,
  traversalRelayRefreshMe,
  TraversalRelayAuthenticationError,
  writeTraversalRelayAccountState,
} from './traversal-relay-client';

class MockWebSocket {
  static instances: MockWebSocket[] = [];
  static OPEN = 1;

  readyState = MockWebSocket.OPEN;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  sent: string[] = [];
  url: string;

  constructor(url: string) {
    this.url = url;
    MockWebSocket.instances.push(this);
  }

  send(payload: string) {
    this.sent.push(payload);
  }

  close() {
    this.readyState = 3;
  }

  emitOpen() {
    this.onopen?.();
  }

  emitMessage(payload: unknown) {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }

  static reset() {
    MockWebSocket.instances = [];
  }
}

const directoryPayload = {
  schemaVersion: 1,
  user: {
    id: 'u1',
    username: 'jason',
  },
  updatedAt: '2026-06-28T10:00:00.000Z',
  devices: [
    {
      deviceId: 'daemon-device',
      deviceName: 'Jason Mac',
      platform: 'darwin',
      appVersion: '0.1.3',
      client: {
        connected: false,
        lastSeenAt: '',
      },
      daemon: {
        hostId: 'daemon-host',
        version: '0.1.3-daemon',
        presence: {
          connected: true,
          lastSeenAt: '2026-06-28T10:00:00.000Z',
        },
        endpoints: [
          {
            id: 'relay-rtc:daemon-host',
            kind: 'relay-rtc',
            relayHostId: 'daemon-host',
            authRequired: true,
            lastSeenAt: '2026-06-28T10:00:00.000Z',
          },
        ],
        sessions: [
          {
            name: 'main',
            updatedAt: '2026-06-28T10:00:00.000Z',
          },
        ],
        lastPublishedAt: '2026-06-28T10:00:00.000Z',
      },
    },
  ],
};

describe('traversal relay client truth', () => {
  beforeEach(() => {
    const storage = new Map<string, string>();
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => {
          storage.set(key, String(value));
        },
        removeItem: (key: string) => {
          storage.delete(key);
        },
      },
    });
    MockWebSocket.reset();
    vi.stubGlobal('WebSocket', MockWebSocket);
    vi.stubGlobal('fetch', vi.fn());
  });

  it('normalizes relay base url to canonical /relay/ root', () => {
    expect(normalizeTraversalRelayBaseUrl('https://coder2.codewhisper.cc')).toBe(
      'https://coder2.codewhisper.cc/relay/',
    );
    expect(normalizeTraversalRelayBaseUrl('https://coder2.codewhisper.cc/relay/devices')).toBe(
      'https://coder2.codewhisper.cc/relay/',
    );
  });

  it('resolves empty relay base url to the built-in default login server', () => {
    expect(getDefaultTraversalRelayBaseUrl()).toBe('https://relay.codewhisper.cc:18443/relay/');
    expect(resolveTraversalRelayBaseUrl('')).toBe(getDefaultTraversalRelayBaseUrl());
    expect(resolveTraversalRelayBaseUrl('   ')).toBe(getDefaultTraversalRelayBaseUrl());
    expect(resolveTraversalRelayBaseUrl('https://relay.example.com')).toBe('https://relay.example.com/relay/');
  });

  it('normalizes legacy fixed relay host aliases to the canonical relay domain', () => {
    expect(normalizeTraversalRelayBaseUrl('https://claw.codewhisper.cc:18443/relay/')).toBe(
      'https://relay.codewhisper.cc:18443/relay/',
    );
    window.localStorage.setItem('zterm:traversal-relay-account', JSON.stringify({
      username: 'jason',
      relayBaseUrl: 'https://claw.codewhisper.cc:18443/relay/',
      accessToken: 'token-1',
      deviceId: 'android-1',
      deviceName: 'ZTerm Android',
      platform: 'android',
      relaySettings: {
        relayBaseUrl: 'https://claw.codewhisper.cc:18443/relay/',
        accessToken: 'token-1',
        userId: 'u1',
        username: 'jason',
        deviceId: 'android-1',
        deviceName: 'ZTerm Android',
        platform: 'android',
        wsDevicesUrl: 'wss://claw.codewhisper.cc:18443/relay/ws/devices',
        wsHostUrl: 'wss://claw.codewhisper.cc:18443/relay/ws/host',
        wsClientUrl: 'wss://claw.codewhisper.cc:18443/relay/ws/client',
        turnUrl: 'turn:claw.codewhisper.cc:3479?transport=udp',
        turnUsername: 'old-turn-user',
        turnCredential: 'old-turn-secret',
      },
    }));

    expect(readTraversalRelayAccountState()?.relayBaseUrl).toBe('https://relay.codewhisper.cc:18443/relay/');
    expect(readTraversalRelayAccountState()?.relaySettings?.relayBaseUrl).toBe('https://relay.codewhisper.cc:18443/relay/');
  });

  it('logs and returns null when stored relay account payload is invalid json', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    window.localStorage.setItem('zterm:traversal-relay-account', '{bad-json');

    expect(readTraversalRelayAccountState()).toBeNull();
    expect(errorSpy).toHaveBeenCalledWith(
      '[traversal-relay-client] Failed to read account state:',
      expect.any(SyntaxError),
    );

    errorSpy.mockRestore();
  });

  it('stores account directory returned by relay login', async () => {
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        ok: true,
        accessToken: 'token-1',
        user: { id: 'u1', username: 'jason', createdAt: 'now' },
        devices: [],
        directory: directoryPayload,
        relayBaseUrl: 'https://relay.example.com/relay/',
        ws: {
          devices: 'wss://relay.example.com/relay/ws/devices',
          host: 'wss://relay.example.com/relay/ws/host',
          client: 'wss://relay.example.com/relay/ws/client',
        },
      }),
    } as Response);

    const account = await traversalRelayLogin({
      relayBaseUrl: 'https://relay.example.com',
      username: 'jason',
      password: 'pw',
    });

    expect(account.directory?.devices[0]?.daemon?.hostId).toBe('daemon-host');
    expect(readTraversalRelayAccountState()?.directory?.devices[0]?.daemon?.sessions[0]?.name).toBe('main');
    expect(account.password).toBe('');
    expect(readTraversalRelayAccountState()?.password).toBe('');
  });

  it('creates a stable per-install relay device id instead of sharing one Android id across phones', async () => {
    Object.defineProperty(window.navigator, 'userAgent', {
      configurable: true,
      value: 'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36',
    });
    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      json: async () => ({
        ok: true,
        accessToken: 'token-1',
        user: { id: 'u1', username: 'jason', createdAt: 'now' },
        devices: [],
        directory: directoryPayload,
        relayBaseUrl: 'https://relay.example.com/relay/',
        ws: {
          devices: 'wss://relay.example.com/relay/ws/devices',
          host: 'wss://relay.example.com/relay/ws/host',
          client: 'wss://relay.example.com/relay/ws/client',
        },
      }),
    } as Response);

    const first = await traversalRelayLogin({
      relayBaseUrl: 'https://relay.example.com',
      username: 'jason',
      password: 'pw',
    });
    const second = await traversalRelayLogin({
      relayBaseUrl: 'https://relay.example.com',
      username: 'jason',
      password: 'pw',
    });

    expect(first.deviceId).toMatch(/^zterm-android-[a-z0-9-]+$/);
    expect(first.deviceId).not.toBe('zterm-android');
    expect(second.deviceId).toBe(first.deviceId);
    expect(readTraversalRelayAccountState()?.relaySettings?.deviceId).toBe(first.deviceId);
  });

  it('migrates and persists a legacy fixed Android device id before opening Relay sockets', () => {
    window.localStorage.setItem('zterm:traversal-relay-account', JSON.stringify({
      username: 'jason',
      relayBaseUrl: 'https://relay.codewhisper.cc:18443/relay/',
      accessToken: 'token-1',
      user: { id: 'u1', username: 'jason', createdAt: 'now' },
      deviceId: 'zterm-android',
      deviceName: 'ZTerm Android',
      platform: 'android',
      devices: [],
      directory: directoryPayload,
      updatedAt: 1,
      relaySettings: {
        relayBaseUrl: 'https://relay.codewhisper.cc:18443/relay/',
        accessToken: 'token-1',
        userId: 'u1',
        username: 'jason',
        deviceId: 'zterm-android',
        deviceName: 'ZTerm Android',
        platform: 'android',
        wsDevicesUrl: 'wss://relay.codewhisper.cc:18443/relay/ws/devices',
        wsHostUrl: 'wss://relay.codewhisper.cc:18443/relay/ws/host',
        wsClientUrl: 'wss://relay.codewhisper.cc:18443/relay/ws/client',
        turnUrl: 'turn:relay.codewhisper.cc:3479?transport=udp',
        turnUsername: 'turn-user',
        turnCredential: 'turn-secret',
        updatedAt: 1,
      },
    }));

    const migrated = migrateTraversalRelayAccountIdentityIfNeeded();
    const first = readTraversalRelayAccountState();
    const second = readTraversalRelayAccountState();
    const persisted = JSON.parse(window.localStorage.getItem('zterm:traversal-relay-account') || '{}');

    expect(migrated).toBe(true);
    expect(first?.deviceId).toMatch(/^zterm-android-[a-z0-9-]+$/);
    expect(first?.deviceId).not.toBe('zterm-android');
    expect(first?.relaySettings?.deviceId).toBe(first?.deviceId);
    expect(second?.deviceId).toBe(first?.deviceId);
    expect(persisted.deviceId).toBe(first?.deviceId);
    expect(persisted.relaySettings.deviceId).toBe(first?.deviceId);

    const socket = connectTraversalRelayDevicesStream({
      account: first!,
      onDevices: vi.fn(),
    }) as unknown as MockWebSocket;
    socket.emitOpen();
    expect(new URL(socket.url).searchParams.get('deviceId')).toBe(first?.deviceId);
    expect(JSON.parse(socket.sent[0] || '{}').payload.deviceId).toBe(first?.deviceId);
  });

  it('preserves an explicit non-legacy device id while aligning nested Relay settings', () => {
    window.localStorage.setItem('zterm:traversal-relay-account', JSON.stringify({
      username: 'jason',
      relayBaseUrl: 'https://relay.codewhisper.cc:18443/relay/',
      accessToken: 'token-1',
      deviceId: 'android-phone-jason-2',
      deviceName: 'Jason Phone',
      platform: 'android',
      devices: [],
      directory: directoryPayload,
      updatedAt: 1,
      relaySettings: {
        relayBaseUrl: 'https://relay.codewhisper.cc:18443/relay/',
        accessToken: 'token-1',
        userId: 'u1',
        username: 'jason',
        deviceId: 'zterm-android',
        deviceName: 'ZTerm Android',
        platform: 'android',
        wsDevicesUrl: 'wss://relay.codewhisper.cc:18443/relay/ws/devices',
        wsHostUrl: 'wss://relay.codewhisper.cc:18443/relay/ws/host',
        wsClientUrl: 'wss://relay.codewhisper.cc:18443/relay/ws/client',
        turnUrl: '',
        turnUsername: '',
        turnCredential: '',
        updatedAt: 1,
      },
    }));

    const account = readTraversalRelayAccountState();

    expect(account?.deviceId).toBe('android-phone-jason-2');
    expect(account?.relaySettings?.deviceId).toBe('android-phone-jason-2');
    expect(account?.deviceName).toBe('Jason Phone');
    expect(account?.relaySettings?.deviceName).toBe('Jason Phone');
  });

  it('rejects relay login responses that do not include a valid account directory', async () => {
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        ok: true,
        accessToken: 'token-1',
        user: { id: 'u1', username: 'jason', createdAt: 'now' },
        devices: [],
        relayBaseUrl: 'https://relay.example.com/relay/',
        ws: {
          devices: 'wss://relay.example.com/relay/ws/devices',
          host: 'wss://relay.example.com/relay/ws/host',
          client: 'wss://relay.example.com/relay/ws/client',
        },
      }),
    } as Response);

    await expect(traversalRelayLogin({
      relayBaseUrl: 'https://relay.example.com',
      username: 'jason',
      password: 'pw',
    })).rejects.toThrow('relay account directory missing or invalid');
    expect(readTraversalRelayAccountState()).toBeNull();
  });

  it('refreshes account control settings from /me and replaces stale stored TURN config', async () => {
    writeTraversalRelayAccountState({
      username: 'jason',
      password: '',
      relayBaseUrl: 'https://relay.codewhisper.cc:18443/relay/',
      accessToken: 'token-1',
      user: { id: 'u1', username: 'jason', createdAt: 'now' },
      deviceId: 'android-1',
      deviceName: 'ZTerm Android',
      platform: 'android',
      devices: [],
      directory: directoryPayload as any,
      updatedAt: 1,
      relaySettings: {
        relayBaseUrl: 'https://relay.codewhisper.cc:18443/relay/',
        accessToken: 'token-1',
        userId: 'u1',
        username: 'jason',
        deviceId: 'android-1',
        deviceName: 'ZTerm Android',
        platform: 'android',
        wsDevicesUrl: 'wss://relay.codewhisper.cc:18443/relay/ws/devices',
        wsHostUrl: 'wss://relay.codewhisper.cc:18443/relay/ws/host',
        wsClientUrl: 'wss://relay.codewhisper.cc:18443/relay/ws/client',
        turnUrl: 'turn:claw.codewhisper.cc:3479?transport=udp',
        turnUsername: 'old-turn-user',
        turnCredential: 'old-turn-secret',
        updatedAt: 1,
      },
    });
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        ok: true,
        user: { id: 'u1', username: 'jason', createdAt: 'now' },
        devices: [],
        directory: directoryPayload,
        relayBaseUrl: 'https://relay.codewhisper.cc:18443/relay/',
        ws: {
          devices: 'wss://relay.codewhisper.cc:18443/relay/ws/devices',
          host: 'wss://relay.codewhisper.cc:18443/relay/ws/host',
          client: 'wss://relay.codewhisper.cc:18443/relay/ws/client',
        },
        turn: {
          url: 'turn:relay.codewhisper.cc:3479?transport=udp',
          username: 'fresh-turn-user',
          credential: 'fresh-turn-secret',
        },
      }),
    } as Response);

    const refreshed = await traversalRelayRefreshMe(readTraversalRelayAccountState()!);

    expect(fetch).toHaveBeenCalledWith(
      'https://relay.codewhisper.cc:18443/relay/api/auth/me',
      expect.objectContaining({
        headers: { authorization: 'Bearer token-1' },
      }),
    );
    expect(refreshed.relaySettings.turnUrl).toBe('turn:relay.codewhisper.cc:3479?transport=udp');
    expect(refreshed.relaySettings.accessToken).toBe('token-1');
    expect(readTraversalRelayAccountState()?.relaySettings?.turnUrl).toBe('turn:relay.codewhisper.cc:3479?transport=udp');
    expect(readTraversalRelayAccountState()?.relaySettings?.turnUsername).toBe('fresh-turn-user');
  });

  it('classifies an authoritative /me rejection without clearing account storage inside the HTTP client', async () => {
    const account = {
      username: 'jason', password: '', relayBaseUrl: 'https://relay.example.com/relay/', accessToken: 'expired-token',
      user: { id: 'u1', username: 'jason', createdAt: 'now' }, deviceId: 'android-1', deviceName: 'Android', platform: 'android',
      devices: [], directory: null, updatedAt: 1,
      relaySettings: {
        relayBaseUrl: 'https://relay.example.com/relay/', accessToken: 'expired-token', userId: 'u1', username: 'jason',
        deviceId: 'android-1', deviceName: 'Android', platform: 'android', wsDevicesUrl: 'wss://relay.example.com/devices',
        wsHostUrl: 'wss://relay.example.com/host', wsClientUrl: 'wss://relay.example.com/client', turnUrl: '', turnUsername: '', turnCredential: '', updatedAt: 1,
      },
    };
    writeTraversalRelayAccountState(account);
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: false,
      status: 401,
      json: async () => ({ message: 'unauthorized' }),
    } as Response);

    await expect(traversalRelayRefreshMe(account)).rejects.toBeInstanceOf(TraversalRelayAuthenticationError);
    expect(readTraversalRelayAccountState()?.accessToken).toBe('expired-token');
  });

  it('classifies a 401 /me rejection before parsing a non-json body', async () => {
    const account = {
      username: 'jason', password: '', relayBaseUrl: 'https://relay.example.com/relay/', accessToken: 'expired-token',
      user: { id: 'u1', username: 'jason', createdAt: 'now' }, deviceId: 'android-1', deviceName: 'Android', platform: 'android',
      devices: [], directory: null, updatedAt: 1,
      relaySettings: {
        relayBaseUrl: 'https://relay.example.com/relay/', accessToken: 'expired-token', userId: 'u1', username: 'jason',
        deviceId: 'android-1', deviceName: 'Android', platform: 'android', wsDevicesUrl: 'wss://relay.example.com/devices',
        wsHostUrl: 'wss://relay.example.com/host', wsClientUrl: 'wss://relay.example.com/client', turnUrl: '', turnUsername: '', turnCredential: '', updatedAt: 1,
      },
    };
    writeTraversalRelayAccountState(account);
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: false,
      status: 401,
      json: async () => {
        throw new SyntaxError('Unexpected end of JSON input');
      },
    } as unknown as Response);

    let caught: unknown = null;
    try {
      await traversalRelayRefreshMe(account);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(TraversalRelayAuthenticationError);
    expect(caught).not.toBeInstanceOf(SyntaxError);
  });

  it('migrates a directly supplied legacy account during control refresh', async () => {
    const legacyState = {
      username: 'jason',
      password: '',
      relayBaseUrl: 'https://relay.codewhisper.cc:18443/relay/',
      accessToken: 'token-1',
      user: { id: 'u1', username: 'jason', createdAt: 'now' },
      deviceId: 'zterm-android',
      deviceName: 'ZTerm Android',
      platform: 'android',
      devices: [],
      directory: directoryPayload as any,
      updatedAt: 1,
      relaySettings: {
        relayBaseUrl: 'https://relay.codewhisper.cc:18443/relay/',
        accessToken: 'token-1',
        userId: 'u1',
        username: 'jason',
        deviceId: 'zterm-android',
        deviceName: 'ZTerm Android',
        platform: 'android',
        wsDevicesUrl: 'wss://relay.codewhisper.cc:18443/relay/ws/devices',
        wsHostUrl: 'wss://relay.codewhisper.cc:18443/relay/ws/host',
        wsClientUrl: 'wss://relay.codewhisper.cc:18443/relay/ws/client',
        turnUrl: '',
        turnUsername: '',
        turnCredential: '',
        updatedAt: 1,
      },
    };
    vi.mocked(fetch).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        ok: true,
        user: { id: 'u1', username: 'jason', createdAt: 'now' },
        devices: [],
        directory: directoryPayload,
        relayBaseUrl: 'https://relay.codewhisper.cc:18443/relay/',
        ws: {
          devices: 'wss://relay.codewhisper.cc:18443/relay/ws/devices',
          host: 'wss://relay.codewhisper.cc:18443/relay/ws/host',
          client: 'wss://relay.codewhisper.cc:18443/relay/ws/client',
        },
      }),
    } as Response);

    const refreshed = await traversalRelayRefreshMe(legacyState);

    expect(refreshed.account.deviceId).toMatch(/^zterm-android-[a-z0-9-]+$/);
    expect(refreshed.account.deviceId).not.toBe('zterm-android');
    expect(refreshed.relaySettings.deviceId).toBe(refreshed.account.deviceId);
    expect(readTraversalRelayAccountState()?.deviceId).toBe(refreshed.account.deviceId);
  });

  it('persists directory snapshots from relay device stream without rewriting devices truth', () => {
    writeTraversalRelayAccountState({
      username: 'jason',
      password: 'pw',
      relayBaseUrl: 'https://relay.example.com/relay/',
      accessToken: 'token-1',
      user: { id: 'u1', username: 'jason', createdAt: 'now' },
      deviceId: 'android-1',
      deviceName: 'ZTerm Android',
      platform: 'android',
      devices: [],
      directory: null,
      updatedAt: 1,
      relaySettings: {
        relayBaseUrl: 'https://relay.example.com/relay/',
        accessToken: 'token-1',
        userId: 'u1',
        username: 'jason',
        deviceId: 'android-1',
        deviceName: 'ZTerm Android',
        platform: 'android',
        wsDevicesUrl: 'wss://relay.example.com/relay/ws/devices',
        wsHostUrl: 'wss://relay.example.com/relay/ws/host',
        wsClientUrl: 'wss://relay.example.com/relay/ws/client',
        turnUrl: '',
        turnUsername: '',
        turnCredential: '',
        updatedAt: 1,
      },
    });
    const onDevices = vi.fn();
    const onDirectory = vi.fn();
    const onError = vi.fn();
    const socket = connectTraversalRelayDevicesStream({
      account: readTraversalRelayAccountState()!,
      onDevices,
      onDirectory,
      onError,
    }) as unknown as MockWebSocket;

    socket.emitMessage({
      type: 'directory-snapshot',
      payload: { directory: directoryPayload },
    });

    expect(onDevices).not.toHaveBeenCalled();
    expect(onDirectory).toHaveBeenCalledWith(expect.objectContaining({
      schemaVersion: 1,
      user: { id: 'u1', username: 'jason' },
    }));
    expect(onError).not.toHaveBeenCalled();
    expect(readTraversalRelayAccountState()?.directory?.devices[0]?.daemon?.endpoints[0]?.kind).toBe('relay-rtc');
  });

  it('routes relay device control pong through the control callback without rewriting account data', () => {
    writeTraversalRelayAccountState({
      username: 'jason',
      password: '',
      relayBaseUrl: 'https://relay.example.com/relay/',
      accessToken: 'token-1',
      user: { id: 'u1', username: 'jason', createdAt: 'now' },
      deviceId: 'android-1',
      deviceName: 'ZTerm Android',
      platform: 'android',
      devices: [],
      directory: null,
      updatedAt: 1,
      relaySettings: {
        relayBaseUrl: 'https://relay.example.com/relay/',
        accessToken: 'token-1',
        userId: 'u1',
        username: 'jason',
        deviceId: 'android-1',
        deviceName: 'ZTerm Android',
        platform: 'android',
        wsDevicesUrl: 'wss://relay.example.com/relay/ws/devices',
        wsHostUrl: 'wss://relay.example.com/relay/ws/host',
        wsClientUrl: 'wss://relay.example.com/relay/ws/client',
        turnUrl: '',
        turnUsername: '',
        turnCredential: '',
        updatedAt: 1,
      },
    });
    const onControlPong = vi.fn();
    const onDevices = vi.fn();
    const socket = connectTraversalRelayDevicesStream({
      account: readTraversalRelayAccountState()!,
      onDevices,
      onControlPong,
    }) as unknown as MockWebSocket;

    socket.emitMessage({
      type: 'control-pong',
      payload: { sentAt: 30_000, receivedAt: 30_100 },
    });

    expect(onControlPong).toHaveBeenCalledWith({ sentAt: 30_000, receivedAt: 30_100 });
    expect(onDevices).not.toHaveBeenCalled();
    expect(readTraversalRelayAccountState()?.updatedAt).toBe(1);
  });

  it('keeps the latest daemon directory when a later legacy devices snapshot arrives', () => {
    const staleDirectory = {
      ...directoryPayload,
      devices: [
        {
          ...directoryPayload.devices[0],
          daemon: {
            ...directoryPayload.devices[0].daemon,
            sessions: [{ name: 'stale', updatedAt: '2026-06-28T09:59:00.000Z' }],
          },
        },
      ],
    };
    const freshDirectory = {
      ...directoryPayload,
      updatedAt: '2026-06-28T10:05:00.000Z',
      devices: [
        directoryPayload.devices[0],
        {
          ...directoryPayload.devices[0],
          deviceId: 'daemon-device-2',
          deviceName: 'Jason Windows',
          platform: 'windows',
          daemon: {
            ...directoryPayload.devices[0].daemon,
            hostId: 'daemon-host-2',
            sessions: [{ name: 'windows-main', updatedAt: '2026-06-28T10:05:00.000Z' }],
          },
        },
      ],
    };
    writeTraversalRelayAccountState({
      username: 'jason',
      password: '',
      relayBaseUrl: 'https://relay.example.com/relay/',
      accessToken: 'token-1',
      user: { id: 'u1', username: 'jason', createdAt: 'now' },
      deviceId: 'android-1',
      deviceName: 'ZTerm Android',
      platform: 'android',
      devices: [],
      directory: staleDirectory as any,
      updatedAt: 1,
      relaySettings: {
        relayBaseUrl: 'https://relay.example.com/relay/',
        accessToken: 'token-1',
        userId: 'u1',
        username: 'jason',
        deviceId: 'android-1',
        deviceName: 'ZTerm Android',
        platform: 'android',
        wsDevicesUrl: 'wss://relay.example.com/relay/ws/devices',
        wsHostUrl: 'wss://relay.example.com/relay/ws/host',
        wsClientUrl: 'wss://relay.example.com/relay/ws/client',
        turnUrl: '',
        turnUsername: '',
        turnCredential: '',
        updatedAt: 1,
      },
    });
    const socket = connectTraversalRelayDevicesStream({
      account: readTraversalRelayAccountState()!,
      onDevices: vi.fn(),
      onDirectory: vi.fn(),
    }) as unknown as MockWebSocket;

    socket.emitMessage({ type: 'directory-snapshot', payload: { directory: freshDirectory } });
    socket.emitMessage({
      type: 'devices-snapshot',
      payload: {
        devices: [{
          deviceId: 'android-1',
          deviceName: 'ZTerm Android',
          platform: 'android',
          appVersion: '0.1.3',
          client: { connected: true, lastSeenAt: '2026-06-28T10:06:00.000Z' },
          daemon: { connected: false, lastSeenAt: '', hostId: '', version: '' },
        }],
      },
    });

    const account = readTraversalRelayAccountState();
    expect(account?.devices).toHaveLength(1);
    expect(account?.directory?.devices.map((device) => device.daemon?.hostId).sort()).toEqual([
      'daemon-host',
      'daemon-host-2',
    ]);
   expect(account?.directory?.devices[1]?.daemon?.sessions[0]?.name).toBe('windows-main');
  });

  it('throws when a stale device stream tries to write to a logged-out account', () => {
    writeTraversalRelayAccountState(null);
    const onError = vi.fn();
    let socket: MockWebSocket;
    expect(() => {
      socket = connectTraversalRelayDevicesStream({
        account: {
          username: 'jason',
          password: '',
          relayBaseUrl: 'https://relay.example.com/relay/',
          accessToken: 'token-old',
          user: { id: 'u1', username: 'jason', createdAt: 'now' },
          deviceId: 'android-1',
          deviceName: 'ZTerm Android',
          platform: 'android',
          devices: [],
          directory: null,
          updatedAt: 1,
          relaySettings: {
            relayBaseUrl: 'https://relay.example.com/relay/',
            accessToken: 'token-old',
            userId: 'u1',
            username: 'jason',
            deviceId: 'android-1',
            deviceName: 'ZTerm Android',
            platform: 'android',
            wsDevicesUrl: 'wss://relay.example.com/relay/ws/devices',
            wsHostUrl: 'wss://relay.example.com/relay/ws/host',
            wsClientUrl: 'wss://relay.example.com/relay/ws/client',
            turnUrl: '',
            turnUsername: '',
            turnCredential: '',
            updatedAt: 1,
          },
        },
        onDevices: vi.fn(),
        onError,
      }) as unknown as MockWebSocket;
      socket.emitMessage({ type: 'devices-snapshot', payload: { devices: [] } });
    }).not.toThrow();
    expect(onError).toHaveBeenCalledWith('relay device stream identity mismatch: account logged out, replaced, or token rotated');
    expect(socket!.readyState).toBe(3);
  });

  it('throws when a stale device stream tries to write to a different-account directory', () => {
    const staleAccount = {
      ...directoryPayload,
      accessToken: 'token-old',
    } as any;
    writeTraversalRelayAccountState({
      username: 'jason',
      password: '',
      relayBaseUrl: 'https://relay.example.com/relay/',
      accessToken: 'token-different',
      user: { id: 'u2', username: 'other', createdAt: 'now' },
      deviceId: 'android-2',
      deviceName: 'Other Android',
      platform: 'android',
      devices: [],
      directory: null,
      updatedAt: 2,
      relaySettings: undefined,
    });
    const onError = vi.fn();
    let socket: MockWebSocket;
    expect(() => {
      socket = connectTraversalRelayDevicesStream({
        account: {
          ...staleAccount,
          relaySettings: {
            relayBaseUrl: 'https://relay.example.com/relay/',
            accessToken: 'token-old',
            userId: 'u1',
            username: 'jason',
            deviceId: 'android-1',
            deviceName: 'ZTerm Android',
            platform: 'android',
            wsDevicesUrl: 'wss://relay.example.com/relay/ws/devices',
            wsHostUrl: 'wss://relay.example.com/relay/ws/host',
            wsClientUrl: 'wss://relay.example.com/relay/ws/client',
            turnUrl: '',
            turnUsername: '',
            turnCredential: '',
            updatedAt: 1,
          },
        },
        onDevices: vi.fn(),
        onError,
      }) as unknown as MockWebSocket;
      socket.emitMessage({ type: 'devices-snapshot', payload: { devices: [] } });
    }).not.toThrow();
    expect(onError).toHaveBeenCalledWith('relay device stream identity mismatch: account logged out, replaced, or token rotated');
    expect(socket!.readyState).toBe(3);
  });
});
