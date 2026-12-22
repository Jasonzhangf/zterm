// @policy-table
import {
  closeSync,
  existsSync,
  fchmodSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'fs';
import { dirname } from 'path';
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'crypto';
import {
  normalizeRelayEndpointCandidates,
  normalizeRelayRegisteredApps,
  normalizeRelayTmuxSessionSnapshots,
  type RelayAccountDirectory,
  type RelayDirectoryDaemon,
  type RelayDirectoryDevice,
  type RelayEndpointCandidate,
  type RelayRegisteredApp,
  type RelayTmuxSessionSnapshot,
} from '@zterm/shared/relay-directory';
import {
  RELAY_ACCOUNT_AUTH_CHIPS,
  RELAY_ACCOUNT_AUTH_TABLE,
  RELAY_CHALLENGE_CONSUME_CHIPS,
  RELAY_CHALLENGE_VERIFICATION_TABLE,
  RELAY_DAEMON_DIRECTORY_PROJECTION_CHIPS,
  RELAY_DAEMON_DIRECTORY_PROJECTION_TABLE,
  RELAY_MACHINE_ACCESS_GATE_CHIPS,
  RELAY_MACHINE_ACCESS_GATE_TABLE,
  RELAY_MACHINE_ENROLL_DECISION_CHIPS,
  RELAY_MACHINE_ENROLL_TABLE,
  RELAY_OFFLINE_DEVICE_CLEANUP_CHIPS,
  RELAY_OFFLINE_DEVICE_CLEANUP_TABLE,
  RELAY_TOKEN_LIFECYCLE_CHIPS,
  RELAY_TOKEN_LIFECYCLE_TABLE,
  RELAY_TOKEN_RETENTION_CHIPS,
  RELAY_TOKEN_RETENTION_TABLE,
} from './relay-store-chips';

export interface TraversalRelayUserRecord {
  id: string;
  username: string;
  passwordSalt: string;
  passwordHash: string;
  createdAt: string;
}

export interface TraversalRelayTokenRecord {
  token: string;
  refreshToken?: string;
  expiresAt?: string;
  userId: string;
  createdAt: string;
  lastUsedAt: string;
  revokedAt?: string;
}

export interface TraversalRelayDeviceRecord {
  userId: string;
  deviceId: string;
  deviceName: string;
  platform: string;
  appVersion: string;
  createdAt: string;
  updatedAt: string;
  lastSeenAt: string;
  clientConnected: boolean;
  clientLastSeenAt: string;
  daemonConnected: boolean;
  daemonLastSeenAt: string;
  daemonHostId: string;
  daemonVersion: string;
  daemonDirectoryPublishedAt: string;
  daemonEndpoints: RelayEndpointCandidate[];
  daemonSessions: RelayTmuxSessionSnapshot[];
  daemonApps?: RelayRegisteredApp[];
}

export interface TraversalRelayStoreData {
  users: TraversalRelayUserRecord[];
  tokens: TraversalRelayTokenRecord[];
  devices: TraversalRelayDeviceRecord[];
  machines: TraversalRelayMachineRecord[];
}

export interface TraversalRelayMachineRecord {
  machineId: string;
  ownerAccountId: string;
  deviceId: string;
  displayName: string;
  status: 'active' | 'revoked';
  deviceTokenHash: string;
  createdAt: string;
  updatedAt: string;
}

export interface TraversalRelayMachineSnapshot {
  machineId: string;
  ownerAccountId: string;
  deviceId: string;
  displayName: string;
  status: 'active' | 'revoked';
  createdAt: string;
  updatedAt: string;
}

export class MachineIdentityError extends Error {
  public constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'MachineIdentityError';
  }
}

export class DeviceCleanupRejectedError extends Error {
  public readonly rejected: Array<{
    deviceId: string;
    reason: 'online' | 'not_owned' | 'not_daemon';
  }>;

  public constructor(rejected: Array<{
    deviceId: string;
    reason: 'online' | 'not_owned' | 'not_daemon';
  }>) {
    super('device cleanup rejected');
    this.name = 'DeviceCleanupRejectedError';
    this.rejected = rejected.map((entry) => ({ ...entry }));
  }
}

export interface TraversalRelayPublicUser {
  id: string;
  username: string;
  createdAt: string;
}

export interface TraversalRelayDeviceSnapshot {
  deviceId: string;
  deviceName: string;
  platform: string;
  appVersion: string;
  createdAt: string;
  updatedAt: string;
  lastSeenAt: string;
  online: boolean;
  client: {
    connected: boolean;
    lastSeenAt: string;
  };
    daemon: {
      connected: boolean;
      lastSeenAt: string;
      hostId: string;
      version: string;
  };
}

function createEmptyStore(): TraversalRelayStoreData {
  return {
    users: [],
    tokens: [],
    devices: [],
    machines: [],
  };
}

function cloneStoreData(data: TraversalRelayStoreData): TraversalRelayStoreData {
  return {
    users: data.users.map((user) => ({ ...user })),
    tokens: data.tokens.map((token) => ({ ...token })),
    devices: data.devices.map((device) => ({
      ...device,
      daemonEndpoints: device.daemonEndpoints.map((endpoint) => ({ ...endpoint })),
      daemonSessions: device.daemonSessions.map((session) => ({ ...session })),
      ...(device.daemonApps ? { daemonApps: device.daemonApps.map((app) => ({ ...app, capabilities: [...app.capabilities] })) } : {}),
    })),
    machines: data.machines.map((machine) => ({ ...machine })),
  };
}

function ensureStoreDir(path: string) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
}

function stableNow() {
  return new Date().toISOString();
}

function randomHex(bytes = 16) {
  return randomBytes(bytes).toString('hex');
}

function hashPassword(password: string, salt: string) {
  return scryptSync(password, salt, 64).toString('hex');
}

function normalizeUsername(value: string) {
  return value.trim().toLowerCase();
}

function normalizeDeviceId(value: string) {
  return value.trim();
}

function hashDeviceToken(value: string) {
  return createHash('sha256').update(value).digest('hex');
}

function asStoredDevice(record: Partial<TraversalRelayDeviceRecord>): TraversalRelayDeviceRecord | null {
const userId = typeof record.userId === 'string' ? record.userId.trim() : '';
const deviceId = typeof record.deviceId === 'string' ? normalizeDeviceId(record.deviceId) : '';
return (!userId || !deviceId) ? (() => {
    return null;
  })() : (() => {
const createdAt = typeof record.createdAt === 'string' && record.createdAt.trim() ? record.createdAt : stableNow();
const updatedAt = typeof record.updatedAt === 'string' && record.updatedAt.trim() ? record.updatedAt : createdAt;
const lastSeenAt = typeof record.lastSeenAt === 'string' && record.lastSeenAt.trim() ? record.lastSeenAt : updatedAt;
const clientLastSeenAt = typeof record.clientLastSeenAt === 'string' ? record.clientLastSeenAt : '';
const daemonLastSeenAt = typeof record.daemonLastSeenAt === 'string' ? record.daemonLastSeenAt : '';
return {
    userId,
    deviceId,
    deviceName: typeof record.deviceName === 'string' ? record.deviceName.trim() : '',
    platform: typeof record.platform === 'string' ? record.platform.trim() : '',
    appVersion: typeof record.appVersion === 'string' ? record.appVersion.trim() : '',
    createdAt,
    updatedAt,
    lastSeenAt,
    // Connection flags describe the process that wrote this file. A restarted
    // relay has no live sockets yet, so loading them as online would create
    // permanent ghost devices. Sockets re-establish presence after startup.
    clientConnected: false,
    clientLastSeenAt,
    daemonConnected: false,
    daemonLastSeenAt,
    daemonHostId: typeof record.daemonHostId === 'string' ? record.daemonHostId.trim() : '',
    daemonVersion: typeof record.daemonVersion === 'string' ? record.daemonVersion.trim() : '',
    daemonDirectoryPublishedAt: typeof record.daemonDirectoryPublishedAt === 'string' ? record.daemonDirectoryPublishedAt : '',
    daemonEndpoints: normalizeRelayEndpointCandidates(record.daemonEndpoints, updatedAt),
    daemonSessions: normalizeRelayTmuxSessionSnapshots(record.daemonSessions, updatedAt),
  };
})();
}

function asStoredMachine(record: Partial<TraversalRelayMachineRecord>): TraversalRelayMachineRecord | null {
const machineId = typeof record.machineId === 'string' ? record.machineId.trim() : '';
const ownerAccountId = typeof record.ownerAccountId === 'string' ? record.ownerAccountId.trim() : '';
const deviceId = typeof record.deviceId === 'string' ? normalizeDeviceId(record.deviceId) : '';
const deviceTokenHash = typeof record.deviceTokenHash === 'string' ? record.deviceTokenHash.trim() : '';
return (!machineId || !ownerAccountId || !deviceId || !deviceTokenHash) ? (() => {
    return null;
  })() : (() => {
const createdAt = typeof record.createdAt === 'string' && record.createdAt.trim() ? record.createdAt : stableNow();
const updatedAt = typeof record.updatedAt === 'string' && record.updatedAt.trim() ? record.updatedAt : createdAt;
return {
    machineId,
    ownerAccountId,
    deviceId,
    displayName: typeof record.displayName === 'string' ? record.displayName.trim() : '',
    status: record.status === 'revoked' ? 'revoked' : 'active',
    deviceTokenHash,
    createdAt,
    updatedAt,
  };
})();
}

function toPublicUser(user: TraversalRelayUserRecord): TraversalRelayPublicUser {
  return {
    id: user.id,
    username: user.username,
    createdAt: user.createdAt,
  };
}

function toMachineSnapshot(record: TraversalRelayMachineRecord): TraversalRelayMachineSnapshot {
  return {
    machineId: record.machineId,
    ownerAccountId: record.ownerAccountId,
    deviceId: record.deviceId,
    displayName: record.displayName,
    status: record.status,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

function toDeviceSnapshot(record: TraversalRelayDeviceRecord): TraversalRelayDeviceSnapshot {
  return {
    deviceId: record.deviceId,
    deviceName: record.deviceName,
    platform: record.platform,
    appVersion: record.appVersion,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    lastSeenAt: record.lastSeenAt,
    online: record.clientConnected || record.daemonConnected,
    client: {
      connected: record.clientConnected,
      lastSeenAt: record.clientLastSeenAt,
    },
    daemon: {
      connected: record.daemonConnected,
      lastSeenAt: record.daemonLastSeenAt,
      hostId: record.daemonHostId,
      version: record.daemonVersion,
    },
  };
}

function assertMachineOutcome(outcome: {
  readonly errorStatus: number | null;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
}): void {
return (outcome.errorStatus !== null && outcome.errorCode && outcome.errorMessage) ? (() => {
    throw new MachineIdentityError(outcome.errorStatus, outcome.errorCode, outcome.errorMessage);
  })() : (() => {
})();
}

function toDirectoryDevice(record: TraversalRelayDeviceRecord): RelayDirectoryDevice {
  const daemonConnected = record.daemonConnected;
  const projection = RELAY_DAEMON_DIRECTORY_PROJECTION_CHIPS.run(
    RELAY_DAEMON_DIRECTORY_PROJECTION_TABLE,
    {
      daemonHostId: record.daemonHostId,
      daemonConnected,
      appCount: record.daemonApps?.length ?? 0,
    },
  );
  const daemon: RelayDirectoryDaemon | null = projection.mode !== 'no-daemon'
    ? {
        hostId: record.daemonHostId,
        version: record.daemonVersion,
        presence: {
          connected: daemonConnected,
          lastSeenAt: record.daemonLastSeenAt,
        },
        endpoints: projection.includeEndpoints
          ? record.daemonEndpoints.map((endpoint) => ({ ...endpoint }))
          : [],
        sessions: projection.includeSessions
          ? record.daemonSessions.map((session) => ({ ...session }))
          : [],
        ...(projection.includeApps && record.daemonApps
          ? { apps: record.daemonApps.map((app) => ({ ...app, capabilities: [...app.capabilities] })) }
          : {}),
        lastPublishedAt: record.daemonDirectoryPublishedAt || record.daemonLastSeenAt,
      }
    : null;
  return {
    deviceId: record.deviceId,
    deviceName: record.deviceName,
    platform: record.platform,
    appVersion: record.appVersion,
    client: {
      connected: record.clientConnected,
      lastSeenAt: record.clientLastSeenAt,
    },
    daemon,
  };
}

const MAX_TOKENS_PER_USER = 64;
const MACHINE_CHALLENGE_TTL_MS = 5 * 60 * 1000;

interface TraversalRelayMachineChallenge {
  requestId: string;
  challenge: string;
  userId: string;
  deviceId: string;
  machineId: string;
  expiresAt: string;
}

function pruneTokensPerUser(
  tokens: TraversalRelayTokenRecord[],
  maxPerUser = MAX_TOKENS_PER_USER,
): TraversalRelayTokenRecord[] {
  const byUser = new Map<string, TraversalRelayTokenRecord[]>();
  __policyT1: for (const token of tokens) {
    for (let __policyOnce1 = (!token || typeof token.userId !== 'string' || typeof token.token !== 'string') ? 1 : 0; __policyOnce1-- > 0;) {
      continue __policyT1;
    }
    let list = byUser.get(token.userId);
    ((!list) ? (() => {
      list = [];
      byUser.set(token.userId, list);
    })() : undefined);
    list.push(token);
  }
  const kept = new Set<TraversalRelayTokenRecord>();
  __policyT2: for (const list of byUser.values()) {
    const retention = RELAY_TOKEN_RETENTION_CHIPS.run(RELAY_TOKEN_RETENTION_TABLE, {
      bucketLength: list.length,
      maxPerUser,
    });
    for (let __policyOnce3 = (retention.action === 'drop-invalid-bucket') ? 1 : 0; __policyOnce3-- > 0;) {
      continue __policyT2;
    }
    for (let __policyOnce4 = (retention.action === 'keep-all-tokens') ? 1 : 0; __policyOnce4-- > 0;) {
      for (const item of list) {
        kept.add(item);
      }
      continue __policyT2;
    }
    const sorted = [...list].sort((left, right) => {
      const leftTime = left.lastUsedAt || left.createdAt || '';
      const rightTime = right.lastUsedAt || right.createdAt || '';
      return leftTime.localeCompare(rightTime);
    });
    for (const item of sorted.slice(-retention.retainCount)) {
      kept.add(item);
    }
  }
  return tokens.filter((token) => kept.has(token));
}

export class TraversalRelayStore {
  private data: TraversalRelayStoreData;
  private readonly enrollChallenges = new Map<string, TraversalRelayMachineChallenge>();
  private readonly possessionChallenges = new Map<string, TraversalRelayMachineChallenge>();

  public constructor(private readonly path: string) {
    ensureStoreDir(this.path);
    this.data = this.load();
  }

  private load(): TraversalRelayStoreData {
return (!existsSync(this.path)) ? (() => {
      return createEmptyStore();
    })() : (() => {
const descriptor = openSync(this.path, 'r');
let raw: string;
try {
      fchmodSync(descriptor, 0o600);
      raw = readFileSync(descriptor, 'utf-8');
    } finally {
      closeSync(descriptor);
    }
return (!raw.trim()) ? (() => {
      return createEmptyStore();
    })() : (() => {
const parsed = JSON.parse(raw) as Partial<TraversalRelayStoreData>;
return {
      users: Array.isArray(parsed.users) ? parsed.users as TraversalRelayUserRecord[] : [],
      tokens: Array.isArray(parsed.tokens)
        ? pruneTokensPerUser(parsed.tokens as TraversalRelayTokenRecord[])
        : [],
      devices: Array.isArray(parsed.devices)
        ? parsed.devices
            .map((entry) => asStoredDevice(entry as Partial<TraversalRelayDeviceRecord>))
            .filter((entry): entry is TraversalRelayDeviceRecord => entry !== null)
        : [],
        machines: Array.isArray(parsed.machines)
          ? parsed.machines
              .map((entry) => asStoredMachine(entry as Partial<TraversalRelayMachineRecord>))
              .filter((entry): entry is TraversalRelayMachineRecord => entry !== null)
          : [],
    };
})();
})();
}

  private persist(data: TraversalRelayStoreData) {
    ensureStoreDir(this.path);
    const tempPath = `${this.path}.${randomHex(8)}.tmp`;
    // Create a new inode so a previously opened temp file cannot read the next snapshot.
    let descriptor: number | undefined = openSync(tempPath, 'wx', 0o600);
    try {
      writeFileSync(descriptor, JSON.stringify(data, null, 2));
      fsyncSync(descriptor);
      closeSync(descriptor);
      descriptor = undefined;
      renameSync(tempPath, this.path);
    } catch (error) {
      ((descriptor !== undefined) ? (() => {
        try {
          closeSync(descriptor);
        } catch {
          // Keep the original persistence error.
        }
      })() : undefined);
      try {
        unlinkSync(tempPath);
      } catch {
        // Keep the original persistence error.
      }
      throw error;
    }
  }

  private commitCandidate<T>(
    mutate: (candidate: TraversalRelayStoreData) => { result: T; commit: boolean },
  ) {
const candidate = cloneStoreData(this.data);
const { result, commit } = mutate(candidate);
return (!commit) ? (() => {
      return result;
    })() : (() => {
this.persist(candidate);
this.data = candidate;
return result;
})();
}

  private requireUserById(data: TraversalRelayStoreData, userId: string) {
const user = data.users.find((entry) => entry.id === userId);
return (!user) ? (() => {
      throw new Error(`user ${userId} not found`);
    })() : (() => {
return user;
})();
}

  private challengeKey(userId: string, requestId: string) {
    return `${userId}:${requestId}`;
  }

  private pruneExpiredChallenges(
    challenges: Map<string, TraversalRelayMachineChallenge>,
    nowMs = Date.now(),
  ) {
    for (const [key, challenge] of challenges) {
      ((Date.parse(challenge.expiresAt) <= nowMs) ? (() => {
        challenges.delete(key);
      })() : undefined);
    }
  }

  private consumeChallenge(
    challenges: Map<string, TraversalRelayMachineChallenge>,
    userId: string,
    requestId: string,
    challengeValue: string,
  ) {
    const key = this.challengeKey(userId, requestId);
    const challenge = challenges.get(key) ?? null;
    const outcome = RELAY_CHALLENGE_CONSUME_CHIPS.run(RELAY_CHALLENGE_VERIFICATION_TABLE, {
      storedChallenge: challenge,
      providedChallengeValue: challengeValue,
      nowMs: Date.now(),
    });
    ((outcome.deleteStoredChallenge) ? (() => {
      challenges.delete(key);
    })() : undefined);
    assertMachineOutcome(outcome);
    return challenge!;
  }

  private getOrCreateDevice(data: TraversalRelayStoreData, userId: string, deviceId: string) {
const normalizedDeviceId = normalizeDeviceId(deviceId);
return (!normalizedDeviceId) ? (() => {
      throw new Error('deviceId is required');
    })() : (() => {
let device = data.devices.find((entry) => entry.userId === userId && entry.deviceId === normalizedDeviceId);
return (device) ? (() => {
      return device;
    })() : (() => {
const now = stableNow();
device = {
      userId,
      deviceId: normalizedDeviceId,
      deviceName: '',
      platform: '',
      appVersion: '',
      createdAt: now,
      updatedAt: now,
      lastSeenAt: now,
      clientConnected: false,
      clientLastSeenAt: '',
      daemonConnected: false,
      daemonLastSeenAt: '',
      daemonHostId: '',
      daemonVersion: '',
      daemonDirectoryPublishedAt: '',
      daemonEndpoints: [],
      daemonSessions: [],
    };
data.devices.push(device);
return device;
})();
})();
}

  private patchDeviceIdentity(
    device: TraversalRelayDeviceRecord,
    input: {
      deviceName?: string;
      platform?: string;
      appVersion?: string;
    },
  ) {
    const nextDeviceName = typeof input.deviceName === 'string' ? input.deviceName.trim() : '';
    const nextPlatform = typeof input.platform === 'string' ? input.platform.trim() : '';
    const nextAppVersion = typeof input.appVersion === 'string' ? input.appVersion.trim() : '';
    ((nextDeviceName) ? (() => {
      device.deviceName = nextDeviceName;
    })() : undefined);
    ((nextPlatform) ? (() => {
      device.platform = nextPlatform;
    })() : undefined);
    ((nextAppVersion) ? (() => {
      device.appVersion = nextAppVersion;
    })() : undefined);
  }

  public register(username: string, password: string) {
const normalizedUsername = normalizeUsername(username);
const auth = RELAY_ACCOUNT_AUTH_CHIPS.run(RELAY_ACCOUNT_AUTH_TABLE, {
      operation: 'register',
      username: normalizedUsername,
      password,
      usernameExists: this.data.users.some((user) => user.username === normalizedUsername),
      passwordMatches: false,
    });
return (auth.errorMessage) ? (() => {
      throw new Error(auth.errorMessage);
    })() : (() => {
const salt = randomHex(16);
const now = stableNow();
const record: TraversalRelayUserRecord = {
      id: randomHex(16),
      username: normalizedUsername,
      passwordSalt: salt,
      passwordHash: hashPassword(password, salt),
      createdAt: now,
    };
return this.commitCandidate((candidate) => {
      candidate.users.push({ ...record });
      return { result: toPublicUser(record), commit: true };
    });
})();
}

  public login(username: string, password: string) {
const normalizedUsername = normalizeUsername(username);
const user = this.data.users.find((entry) => entry.username === normalizedUsername);
const passwordMatches = user
      ? (() => {
          const expected = Buffer.from(user.passwordHash, 'hex');
          const actual = Buffer.from(hashPassword(password, user.passwordSalt), 'hex');
          return expected.length === actual.length && timingSafeEqual(expected, actual);
        })()
      : false;
const auth = RELAY_ACCOUNT_AUTH_CHIPS.run(RELAY_ACCOUNT_AUTH_TABLE, {
      operation: 'login',
      username: normalizedUsername,
      password,
      usernameExists: Boolean(user),
      passwordMatches,
    });
return (auth.errorMessage || !user) ? (() => {
      throw new Error(auth.errorMessage ?? 'invalid username or password');
    })() : (() => {
const now = stableNow();
const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
const tokenRecord: TraversalRelayTokenRecord = {
      token: randomHex(24),
      refreshToken: randomHex(24),
      expiresAt,
      userId: user.id,
      createdAt: now,
      lastUsedAt: now,
    };
return this.commitCandidate((candidate) => {
      candidate.tokens.push({ ...tokenRecord });
      candidate.tokens = pruneTokensPerUser(candidate.tokens);
      return {
        result: {
          token: tokenRecord.token,
          refreshToken: tokenRecord.refreshToken!,
          expiresAt,
          user: toPublicUser(user),
        },
        commit: true,
      };
    });
})();
}

  public refreshToken(refreshToken: string) {
const normalized = refreshToken.trim();
const existing = normalized
      ? this.data.tokens.find(
          (entry) => !entry.revokedAt && (entry.refreshToken === normalized || entry.token === normalized),
        )
      : undefined;
const user = existing
      ? this.data.users.find((entry) => entry.id === existing.userId)
      : undefined;
const lifecycle = RELAY_TOKEN_LIFECYCLE_CHIPS.run(RELAY_TOKEN_LIFECYCLE_TABLE, {
      operation: 'refresh',
      rawToken: normalized,
      tokenExists: Boolean(existing),
      isRevoked: Boolean(existing?.revokedAt),
      userExists: Boolean(user),
    });
return (lifecycle.errorMessage || !existing || !user) ? (() => {
      throw new Error(lifecycle.errorMessage ?? 'invalid refresh token');
    })() : (() => {
const now = stableNow();
const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
const nextRecord: TraversalRelayTokenRecord = {
      token: randomHex(24),
      refreshToken: randomHex(24),
      expiresAt,
      userId: user.id,
      createdAt: now,
      lastUsedAt: now,
    };
return this.commitCandidate((candidate) => {
      const old = candidate.tokens.find((entry) => entry.token === existing.token);
      ((old) ? (() => {
        old.revokedAt = now;
      })() : undefined);
      candidate.tokens.push({ ...nextRecord });
      candidate.tokens = pruneTokensPerUser(candidate.tokens);
      return {
        result: {
          token: nextRecord.token,
          refreshToken: nextRecord.refreshToken!,
          expiresAt,
          user: toPublicUser(user),
        },
        commit: lifecycle.commitMutation,
      };
    });
})();
}

  public authenticate(token: string) {
const normalized = token.trim();
const record = normalized
      ? this.data.tokens.find((entry) => entry.token === normalized)
      : undefined;
const user = record
      ? this.data.users.find((entry) => entry.id === record.userId)
      : undefined;
const lifecycle = RELAY_TOKEN_LIFECYCLE_CHIPS.run(RELAY_TOKEN_LIFECYCLE_TABLE, {
      operation: 'authenticate',
      rawToken: normalized,
      tokenExists: Boolean(record),
      isRevoked: Boolean(record?.revokedAt),
      userExists: Boolean(user),
    });
return (!lifecycle.commitMutation || !record || !user) ? (() => {
      return null;
    })() : (() => {
const lastUsedAt = stableNow();
return this.commitCandidate((candidate) => {
const candidateRecord = candidate.tokens.find((entry) => entry.token === record.token);
return (!candidateRecord) ? (() => {
        throw new Error(`token ${record.token} not found`);
      })() : (() => {
candidateRecord.lastUsedAt = lastUsedAt;
return { result: toPublicUser(user), commit: true };
})();
});
})();
}

  public revokeToken(token: string) {
    const normalizedToken = token.trim();
    const now = stableNow();
    return this.commitCandidate((candidate) => {
const record = normalizedToken
        ? candidate.tokens.find((entry) => entry.token === normalizedToken)
        : undefined;
const lifecycle = RELAY_TOKEN_LIFECYCLE_CHIPS.run(RELAY_TOKEN_LIFECYCLE_TABLE, {
        operation: 'revoke',
        rawToken: normalizedToken,
        tokenExists: Boolean(record),
        isRevoked: Boolean(record?.revokedAt),
        userExists: false,
      });
return (!lifecycle.commitMutation || !record) ? (() => {
        return { result: false, commit: false };
      })() : (() => {
record.revokedAt = now;
return { result: true, commit: true };
})();
});
  }

  public setClientConnected(options: {
    userId: string;
    deviceId: string;
    deviceName?: string;
    platform?: string;
    appVersion?: string;
    connected: boolean;
  }) {
    const now = stableNow();
    return this.commitCandidate((candidate) => {
      this.requireUserById(candidate, options.userId);
      const device = this.getOrCreateDevice(candidate, options.userId, options.deviceId);
      this.patchDeviceIdentity(device, options);
      device.clientConnected = options.connected;
      device.updatedAt = now;
      device.lastSeenAt = now;
      device.clientLastSeenAt = now;
      return { result: toDeviceSnapshot(device), commit: true };
    });
  }

  public publishDaemonDirectory(options: {
    userId: string;
    deviceId: string;
    hostId: string;
    deviceName?: string;
    platform?: string;
    appVersion?: string;
    daemonVersion?: string;
    endpoints?: RelayEndpointCandidate[];
    sessions?: RelayTmuxSessionSnapshot[];
    apps?: RelayRegisteredApp[];
    publishedAt?: string;
  }) {
    const hostId = options.hostId.trim();
    const now = stableNow();
    const publishedAt = options.publishedAt?.trim() || now;
    return this.commitCandidate((candidate) => {
this.requireUserById(candidate, options.userId);
return (!hostId) ? (() => {
        throw new Error('hostId is required');
      })() : (() => {
const device = this.getOrCreateDevice(candidate, options.userId, options.deviceId);
this.patchDeviceIdentity(device, options);
device.daemonConnected = true;
device.daemonHostId = hostId;
device.daemonLastSeenAt = now;
device.daemonDirectoryPublishedAt = publishedAt;
device.updatedAt = now;
device.lastSeenAt = now;
((typeof options.daemonVersion === 'string' && options.daemonVersion.trim()) ? (() => {
        device.daemonVersion = options.daemonVersion.trim();
      })() : undefined);
device.daemonEndpoints = normalizeRelayEndpointCandidates(options.endpoints, publishedAt)
        .map((endpoint) => ({ ...endpoint }));
device.daemonSessions = normalizeRelayTmuxSessionSnapshots(options.sessions, publishedAt)
        .map((session) => ({ ...session }));
((options.apps !== undefined) ? (() => {
        device.daemonApps = normalizeRelayRegisteredApps(options.apps, publishedAt)
          .map((app) => ({ ...app, capabilities: [...app.capabilities] }));
      })() : undefined);
return { result: toDirectoryDevice(device), commit: true };
})();
});
  }

  public setDaemonConnected(options: {
    userId: string;
    deviceId: string;
    hostId: string;
    deviceName?: string;
    platform?: string;
    appVersion?: string;
    daemonVersion?: string;
    connected: boolean;
  }) {
    const hostId = options.hostId.trim();
    const now = stableNow();
    return this.commitCandidate((candidate) => {
this.requireUserById(candidate, options.userId);
return (!hostId) ? (() => {
        throw new Error('hostId is required');
      })() : (() => {
const device = this.getOrCreateDevice(candidate, options.userId, options.deviceId);
this.patchDeviceIdentity(device, options);
device.daemonConnected = options.connected;
device.daemonHostId = hostId;
device.daemonLastSeenAt = now;
device.updatedAt = now;
device.lastSeenAt = now;
((typeof options.daemonVersion === 'string' && options.daemonVersion.trim()) ? (() => {
        device.daemonVersion = options.daemonVersion.trim();
      })() : undefined);
return { result: toDeviceSnapshot(device), commit: true };
})();
});
  }

  public clearOtherDaemonHostBindings(options: {
    userId: string;
    deviceId: string;
    hostId: string;
  }) {
    const deviceId = normalizeDeviceId(options.deviceId);
    const hostId = options.hostId.trim();
    const now = stableNow();
    return this.commitCandidate((candidate) => {
this.requireUserById(candidate, options.userId);
return (!deviceId || !hostId) ? (() => {
        return { result: false, commit: false };
      })() : (() => {
let changed = false;
__policyT3: for (const device of candidate.devices) {
        for (let __policyOnce15 = (device.userId !== options.userId
          || device.deviceId === deviceId
          || device.daemonHostId !== hostId
          || !device.daemonConnected) ? 1 : 0; __policyOnce15-- > 0;) {
          continue __policyT3;
        }
        device.daemonConnected = false;
        device.daemonLastSeenAt = '';
        device.daemonHostId = '';
        device.daemonVersion = '';
        device.daemonDirectoryPublishedAt = '';
        device.daemonEndpoints = [];
        device.daemonSessions = [];
        device.updatedAt = now;
        device.lastSeenAt = now;
        changed = true;
      }
return { result: changed, commit: changed };
})();
});
  }

  public cleanupOfflineDevices(
    userId: string,
    deviceIds: readonly string[],
    isPhysicallyConnected: (deviceId: string, daemonHostId: string) => boolean,
  ): { removedDeviceIds: string[]; absentDeviceIds: string[] } {
this.requireUserById(this.data, userId);
return (!Array.isArray(deviceIds) || deviceIds.length < 1 || deviceIds.length > 100) ? (() => {
      throw new Error('deviceIds must contain between 1 and 100 unique exact IDs');
    })() : (() => {
const requestedDeviceIds = Array.from(deviceIds);
const requested = new Set<string>();
for (const deviceId of requestedDeviceIds) {
      ((typeof deviceId !== 'string'
        || deviceId.length === 0
        || deviceId.trim() !== deviceId
        || requested.has(deviceId)) ? (() => {
        throw new Error('deviceIds must contain between 1 and 100 unique exact IDs');
      })() : undefined);
      requested.add(deviceId);
    }
const ownedRowsByDeviceId = new Map<string, TraversalRelayDeviceRecord[]>();
const foreignDeviceIds = new Set<string>();
__policyT4: for (const device of this.data.devices) {
      for (let __policyOnce17 = (!requested.has(device.deviceId)) ? 1 : 0; __policyOnce17-- > 0;) {
        continue __policyT4;
      }
      ((device.userId === userId) ? (() => {
        const rows = ownedRowsByDeviceId.get(device.deviceId) ?? [];
        rows.push(device);
        ownedRowsByDeviceId.set(device.deviceId, rows);
      })() : (() => {
        foreignDeviceIds.add(device.deviceId);
      })());
    }
const removedDeviceIds: string[] = [];
const absentDeviceIds: string[] = [];
const rejected: Array<{
      deviceId: string;
      reason: 'online' | 'not_owned' | 'not_daemon';
    }> = [];
for (const deviceId of requestedDeviceIds) {
      const ownedRows = ownedRowsByDeviceId.get(deviceId) ?? [];
      const outcome = RELAY_OFFLINE_DEVICE_CLEANUP_CHIPS.run(RELAY_OFFLINE_DEVICE_CLEANUP_TABLE, {
        deviceId,
        ownedRows,
        ownedByForeignAccount: foreignDeviceIds.has(deviceId),
        isPhysicallyConnected,
      });
      ((outcome.rejectReason !== null) ? (() => {
        rejected.push({ deviceId, reason: outcome.rejectReason });
      })() : (() => { ((outcome.disposition === 'mark-absent') ? (() => {
        absentDeviceIds.push(deviceId);
      })() : (() => { ((outcome.disposition === 'remove-offline-daemon') ? (() => {
        removedDeviceIds.push(deviceId);
      })() : undefined); })()); })());
    }
return (rejected.length > 0) ? (() => {
      throw new DeviceCleanupRejectedError(rejected);
    })() : (removedDeviceIds.length === 0) ? (() => {
      return {
        removedDeviceIds: [],
        absentDeviceIds: absentDeviceIds.slice(),
      };
    })() : (() => {
const removed = new Set(removedDeviceIds);
return this.commitCandidate((candidate) => {
      candidate.devices = candidate.devices.filter(
        (device) => device.userId !== userId || !removed.has(device.deviceId),
      );
      return {
        result: {
          removedDeviceIds: removedDeviceIds.slice(),
          absentDeviceIds: absentDeviceIds.slice(),
        },
        commit: true,
      };
    });
})();
})();
}

  public listDevices(userId: string) {
    this.requireUserById(this.data, userId);
    return this.data.devices
      .filter((entry) => entry.userId === userId)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt) || left.deviceId.localeCompare(right.deviceId))
      .map((entry) => toDeviceSnapshot(entry));
  }

  public createEnrollChallenge(userId: string, deviceId: string) {
this.requireUserById(this.data, userId);
const normalizedDeviceId = normalizeDeviceId(deviceId);
return (!normalizedDeviceId) ? (() => {
      throw new MachineIdentityError(400, 'invalid_machine_request', 'deviceId is required');
    })() : (() => {
this.pruneExpiredChallenges(this.enrollChallenges);
const requestId = randomHex(16);
const challenge: TraversalRelayMachineChallenge = {
      requestId,
      challenge: randomHex(24),
      userId,
      deviceId: normalizedDeviceId,
      machineId: '',
      expiresAt: new Date(Date.now() + MACHINE_CHALLENGE_TTL_MS).toISOString(),
    };
this.enrollChallenges.set(this.challengeKey(userId, requestId), challenge);
return {
      requestId: challenge.requestId,
      challenge: challenge.challenge,
      expiresAt: challenge.expiresAt,
    };
})();
}

  public verifyEnrollChallenge(options: {
    userId: string;
    requestId: string;
    challenge: string;
    deviceToken: string;
    displayName?: string;
  }) {
this.requireUserById(this.data, options.userId);
const pending = this.consumeChallenge(
      this.enrollChallenges,
      options.userId,
      options.requestId,
      options.challenge,
    );
const deviceToken = options.deviceToken;
return (!deviceToken.trim()) ? (() => {
      throw new MachineIdentityError(
        400,
        'invalid_machine_request',
        'deviceToken is required',
      );
    })() : (() => {
const deviceTokenHash = hashDeviceToken(deviceToken);
const now = stableNow();
return this.commitCandidate((candidate) => {
this.requireUserById(candidate, options.userId);
const existingByProof =
        candidate.machines.find(
          (machine) => machine.deviceTokenHash === deviceTokenHash,
        ) ?? null;
const existingDevice = candidate.machines.find(
        (machine) => (
          machine.ownerAccountId === options.userId
          && machine.deviceId === pending.deviceId
        ),
      );
const enrollOutcome = RELAY_MACHINE_ENROLL_DECISION_CHIPS.run(RELAY_MACHINE_ENROLL_TABLE, {
        callerUserId: options.userId,
        targetDeviceId: pending.deviceId,
        existingByProof,
        hasExistingAccountDeviceBinding: Boolean(existingDevice),
      });
assertMachineOutcome(enrollOutcome);
return (enrollOutcome.disposition === 'reuse-existing-machine-idempotent'
        && existingByProof) ? (() => {
        return { result: toMachineSnapshot(existingByProof), commit: false };
      })() : (() => {
const machine: TraversalRelayMachineRecord = {
        machineId: `mach_${randomHex(16)}`,
        ownerAccountId: options.userId,
        deviceId: pending.deviceId,
        displayName: options.displayName?.trim() || pending.deviceId,
        status: 'active',
        deviceTokenHash,
        createdAt: now,
        updatedAt: now,
      };
candidate.machines.push({ ...machine });
return { result: toMachineSnapshot(machine), commit: true };
})();
});
})();
}

  public createPossessionChallenge(userId: string, machineId: string) {
    this.requireUserById(this.data, userId);
    const machine = this.data.machines.find((entry) => entry.machineId === machineId) ?? null;
    const gateOutcome = RELAY_MACHINE_ACCESS_GATE_CHIPS.run(RELAY_MACHINE_ACCESS_GATE_TABLE, {
      operation: 'create-possession',
      callerUserId: userId,
      machine,
    });
    assertMachineOutcome(gateOutcome);
    const verifiedMachine = machine!;
    this.pruneExpiredChallenges(this.possessionChallenges);
    const requestId = randomHex(16);
    const challenge: TraversalRelayMachineChallenge = {
      requestId,
      challenge: randomHex(24),
      userId,
      deviceId: verifiedMachine.deviceId,
      machineId: verifiedMachine.machineId,
      expiresAt: new Date(Date.now() + MACHINE_CHALLENGE_TTL_MS).toISOString(),
    };
    this.possessionChallenges.set(this.challengeKey(userId, requestId), challenge);
    return {
      requestId: challenge.requestId,
      challenge: challenge.challenge,
      expiresAt: challenge.expiresAt,
    };
  }

  public verifyPossessionChallenge(options: {
    userId: string;
    requestId: string;
    challenge: string;
    deviceToken: string;
  }) {
    this.requireUserById(this.data, options.userId);
    const pending = this.consumeChallenge(
      this.possessionChallenges,
      options.userId,
      options.requestId,
      options.challenge,
    );
    const machine = this.data.machines.find((entry) => entry.machineId === pending.machineId) ?? null;
    const gateOutcome = RELAY_MACHINE_ACCESS_GATE_CHIPS.run(RELAY_MACHINE_ACCESS_GATE_TABLE, {
      operation: 'verify-possession',
      callerUserId: options.userId,
      machine,
      providedTokenHash: hashDeviceToken(options.deviceToken),
    });
    assertMachineOutcome(gateOutcome);
    return toMachineSnapshot(machine!);
  }

  public revokeMachine(userId: string, machineId: string) {
    this.requireUserById(this.data, userId);
    const now = stableNow();
    return this.commitCandidate((candidate) => {
const machine = candidate.machines.find((entry) => entry.machineId === machineId) ?? null;
const gateOutcome = RELAY_MACHINE_ACCESS_GATE_CHIPS.run(RELAY_MACHINE_ACCESS_GATE_TABLE, {
        operation: 'revoke',
        callerUserId: userId,
        machine,
      });
assertMachineOutcome(gateOutcome);
const verifiedMachine = machine!;
return (gateOutcome.disposition === 'noop-already-revoked') ? (() => {
        return { result: toMachineSnapshot(verifiedMachine), commit: false };
      })() : (() => {
verifiedMachine.status = 'revoked';
verifiedMachine.updatedAt = now;
return { result: toMachineSnapshot(verifiedMachine), commit: true };
})();
});
  }

  public listMachines(userId: string) {
    this.requireUserById(this.data, userId);
    return this.data.machines
      .filter((machine) => machine.ownerAccountId === userId)
      .sort((left, right) => (
        right.updatedAt.localeCompare(left.updatedAt)
        || left.machineId.localeCompare(right.machineId)
      ))
      .map((machine) => toMachineSnapshot(machine));
  }

  public getAccountDirectory(userId: string): RelayAccountDirectory {
    const user = this.requireUserById(this.data, userId);
    const devices = this.data.devices
      .filter((entry) => entry.userId === userId)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt) || left.deviceId.localeCompare(right.deviceId))
      .map((entry) => toDirectoryDevice(entry));
    return {
      schemaVersion: 1,
      user: {
        id: user.id,
        username: user.username,
      },
      devices,
      updatedAt: stableNow(),
    };
  }

  public summary() {
    return {
      users: this.data.users.length,
      tokens: this.data.tokens.length,
      devices: this.data.devices.length,
      machines: this.data.machines.length,
    };
  }
}

