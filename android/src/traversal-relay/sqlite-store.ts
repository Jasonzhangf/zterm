import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  FILE_HUB_CONFIG_SCHEMA_VERSION,
  QUICK_PHRASE_TOMBSTONE_RETENTION_MS,
  createDefaultAccountFileHubConfig,
  mergeQuickPhrases,
  normalizeQuickPhraseItems,
  normalizeRemoteWindowShortcutUpdatedAt,
  normalizeSyncedRemoteWindowShortcuts,
  parseAccountFileHubConfig,
  pruneQuickPhraseTombstones,
  type AccountFileHubConfig,
  type QuickPhraseItem,
  type SyncedRemoteWindowShortcutCatalogSnapshot,
} from '@zterm/shared';
import {
  CLI_SLOT_CONFIG_SCHEMA_VERSION,
  parseSyncedSlot,
  parseSyncedSlotBinding,
  parseSyncedSlots,
  type CloudSlotState,
  type SyncedSlot,
  type SyncedSlotBinding,
} from '@zterm/shared/connection/cli-slot-config';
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
  LayoutSyncValidationError,
  SYNCED_LAYOUT_MAX_CLOUD_COUNT,
  SYNCED_LAYOUT_SCHEMA_VERSION,
  computeSyncedLayoutContentHash,
  parseSyncedWindowGroup,
  parseSyncedWindowGroupDraft,
  type SyncedWindowGroup,
  type SyncedWindowGroupDraft,
} from '@zterm/shared/workspace/synced-layout';
import {
  asTrimmedString,
  assertCondition,
  failWith,
  isRecord,
  normalizeKey,
  requireValue,
} from './casdoor-auth-helpers';
import {
  SyncedLayoutConflictError,
  SyncedLayoutNotFoundError,
} from './layout-sync-store';
import {
  GLOBAL_NETWORK_POLICY_SCHEMA_VERSION,
  type GlobalNetworkPriorityPolicy,
  type NetworkPolicyWriteResult,
} from './network-policy-store';
import {
  RELAY_DAEMON_DIRECTORY_PROJECTION_CHIPS,
  RELAY_DAEMON_DIRECTORY_PROJECTION_TABLE,
  RELAY_MACHINE_ACCESS_GATE_CHIPS,
  RELAY_MACHINE_ACCESS_GATE_TABLE,
  RELAY_MACHINE_ENROLL_DECISION_CHIPS,
  RELAY_MACHINE_ENROLL_TABLE,
  RELAY_OFFLINE_DEVICE_CLEANUP_CHIPS,
  RELAY_OFFLINE_DEVICE_CLEANUP_TABLE,
} from './relay-store-chips';
import {
  decideDeviceMergePlan,
  decideDeviceMutationAdmission,
  decideDeviceQuotaAdmission,
  type DeviceQuotaStatus,
  type RelayUserRole,
  type SqliteDeviceMergeAction,
  type SqliteDeviceMutationAction,
  type SqliteDeviceQuotaAction,
} from './sqlite-store-policy';
import {
  computeQuotaStatus,
  hasNonEmptyJsonArray,
  latestTimestamp,
  normalizeMaxDevices,
  normalizeOptionalDeviceId,
  normalizePrimaryNetwork,
  normalizeRole,
  normalizeUpdatedAtMs,
  parseJsonArray,
  safeParseJson,
} from './sqlite-store-helpers';
import {
  DeviceCleanupRejectedError,
  MachineIdentityError,
  consumeChallengeFromMap,
  createMachineChallengeEntry,
  toMachineSnapshot,
  type TraversalRelayDeviceSnapshot,
  type TraversalRelayMachineRecord,
  type TraversalRelayMachineSnapshot,
  type TraversalRelayPublicUser,
} from './store';

interface SqliteStatementSync {
  run(...params: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint };
  get(...params: unknown[]): unknown;
  all<T = unknown>(...params: unknown[]): T[];
}

interface SqliteDatabaseSync {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatementSync;
  close(): void;
}

type SqliteModule = {
  DatabaseSync: new (path: string) => SqliteDatabaseSync;
};

function loadNodeSqlite(): SqliteModule {
  const proc = process as NodeJS.Process & {
    getBuiltinModule?: (id: string) => unknown;
  };
  const builtin = typeof proc.getBuiltinModule === 'function'
    ? proc.getBuiltinModule('node:sqlite')
    : undefined;
  assertCondition(
    Boolean(builtin && typeof (builtin as SqliteModule).DatabaseSync === 'function'),
    () => new Error('node:sqlite DatabaseSync is unavailable; Node.js >= 22.5 is required'),
  );
  return builtin as SqliteModule;
}

export {
  DeviceCleanupRejectedError,
  MachineIdentityError,
  SyncedLayoutConflictError,
  SyncedLayoutNotFoundError,
  type DeviceQuotaStatus,
  type RelayUserRole,
};

export interface RelayUserMapping {
  userId: string;
  casdoorSub: string | null;
  username: string;
  email: string;
  role: RelayUserRole;
  maxDevices: number | null;
  disabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface UpsertUserMappingInput {
  userId: string;
  casdoorSub?: string | null;
  username: string;
  email?: string;
  role?: RelayUserRole;
  maxDevices?: number | null;
  disabled?: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface AdminUserSummary {
  userId: string;
  casdoorSub: string | null;
  username: string;
  email: string;
  role: RelayUserRole;
  maxDevices: number | null;
  effectiveLimit: number | null;
  unlimited: boolean;
  disabled: boolean;
  deviceCount: number;
  onlineCount: number;
  lastSeenAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface RelaySqliteDeviceSnapshot extends TraversalRelayDeviceSnapshot {
  alias: string;
  note: string;
}

export interface AdminDeviceSnapshot extends RelaySqliteDeviceSnapshot {
  userId: string;
  username: string;
  email: string;
}

export interface RelayDeviceAliasRecord {
  userId: string;
  aliasDeviceId: string;
  targetDeviceId: string;
  absorbedHostId: string;
  createdAt: string;
}

export interface RelayAuditLogEntry {
  id: number;
  actorUserId: string;
  actorUsername: string;
  action: string;
  targetUserId: string;
  targetDeviceId: string;
  detail: Record<string, unknown>;
  createdAt: string;
}

export interface AppendAuditLogInput {
  actorUserId: string;
  actorUsername: string;
  action: string;
  targetUserId?: string;
  targetDeviceId?: string;
  detail?: Record<string, unknown>;
  createdAt?: string;
}

export interface ListAuditLogsOptions {
  limit?: number;
  offset?: number;
  targetUserId?: string;
}

export interface DeleteDeviceResult {
  deletedDeviceId: string;
  detachedSlots: number;
  hadHostId: boolean;
}

export interface MergeDevicesResult {
  targetDevice: RelaySqliteDeviceSnapshot;
  mergedSourceIds: string[];
  absorbedHostIds: string[];
  rewrittenSlotCount: number;
}

export interface SeedDeviceInput {
  userId: string;
  deviceId: string;
  deviceName?: string;
  alias?: string;
  note?: string;
  platform?: string;
  appVersion?: string;
  createdAt?: string;
  updatedAt?: string;
  lastSeenAt?: string;
  clientConnected?: boolean;
  clientLastSeenAt?: string;
  daemonConnected?: boolean;
  daemonLastSeenAt?: string;
  daemonHostId?: string;
  daemonVersion?: string;
  daemonDirectoryPublishedAt?: string;
  daemonEndpoints?: RelayEndpointCandidate[];
  daemonSessions?: RelayTmuxSessionSnapshot[];
  daemonApps?: RelayRegisteredApp[];
}

export interface RelaySqliteStoreOptions {
  defaultMaxDevices?: number;
  resetPresenceOnOpen?: boolean;
}

export class DeviceQuotaExceededError extends Error {
  public readonly code = 'DEVICE_QUOTA_EXCEEDED';
  public readonly statusCode = 403;

  public constructor(
    public readonly used: number,
    public readonly limit: number,
    message?: string,
  ) {
    super(message ?? `Device quota exceeded (${used}/${limit})`);
    this.name = 'DeviceQuotaExceededError';
  }
}

export class RelayDeviceNotFoundError extends Error {
  public readonly code = 'DEVICE_NOT_FOUND';
  public readonly statusCode = 404;

  public constructor(deviceId: string) {
    super(`Device ${deviceId} not found`);
    this.name = 'RelayDeviceNotFoundError';
  }
}

export class RelayDeviceMergeError extends Error {
  public readonly code = 'DEVICE_MERGE_INVALID';
  public readonly statusCode = 400;

  public constructor(message: string) {
    super(message);
    this.name = 'RelayDeviceMergeError';
  }
}

interface RawUserRow {
  user_id: string;
  casdoor_sub: string | null;
  username: string;
  email: string;
  role: string;
  max_devices: number | null;
  disabled: number;
  created_at: string;
  updated_at: string;
}

interface RawDeviceRow {
  user_id: string;
  device_id: string;
  device_name: string;
  alias: string;
  note: string;
  platform: string;
  app_version: string;
  created_at: string;
  updated_at: string;
  last_seen_at: string;
  client_connected: number;
  client_last_seen_at: string;
  daemon_connected: number;
  daemon_last_seen_at: string;
  daemon_host_id: string;
  daemon_version: string;
  daemon_directory_published_at: string;
  daemon_endpoints_json: string;
  daemon_sessions_json: string;
  daemon_apps_json: string | null;
}

interface RawAdminDeviceRow extends RawDeviceRow {
  username: string;
  email: string;
}

interface RawAdminUserRow extends RawUserRow {
  device_count: number;
  online_count: number;
  last_seen_at: string;
}

interface RawMachineRow {
  machine_id: string;
  owner_account_id: string;
  device_id: string;
  display_name: string;
  status: string;
  device_token_hash: string;
  created_at: string;
  updated_at: string;
}

interface RawAliasRow {
  user_id: string;
  alias_device_id: string;
  target_device_id: string;
  absorbed_host_id: string;
  created_at: string;
}

interface RawAuditRow {
  id: number;
  actor_user_id: string;
  actor_username: string;
  action: string;
  target_user_id: string;
  target_device_id: string;
  detail_json: string;
  created_at: string;
}

interface PendingMachineChallenge {
  requestId: string;
  challenge: string;
  userId: string;
  deviceId: string;
  machineId: string;
  expiresAt: string;
}

const MACHINE_CHALLENGE_TTL_MS = 5 * 60 * 1000;
const DEFAULT_MAX_DEVICES = 5;
const SCHEMA_SQL = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS user_mappings (
  user_id TEXT PRIMARY KEY,
  casdoor_sub TEXT UNIQUE,
  username TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'user',
  max_devices INTEGER,
  disabled INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS devices (
  user_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  device_name TEXT NOT NULL DEFAULT '',
  alias TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  platform TEXT NOT NULL DEFAULT '',
  app_version TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  client_connected INTEGER NOT NULL DEFAULT 0,
  client_last_seen_at TEXT NOT NULL DEFAULT '',
  daemon_connected INTEGER NOT NULL DEFAULT 0,
  daemon_last_seen_at TEXT NOT NULL DEFAULT '',
  daemon_host_id TEXT NOT NULL DEFAULT '',
  daemon_version TEXT NOT NULL DEFAULT '',
  daemon_directory_published_at TEXT NOT NULL DEFAULT '',
  daemon_endpoints_json TEXT NOT NULL DEFAULT '[]',
  daemon_sessions_json TEXT NOT NULL DEFAULT '[]',
  daemon_apps_json TEXT,
  PRIMARY KEY (user_id, device_id)
);

CREATE TABLE IF NOT EXISTS device_aliases (
  user_id TEXT NOT NULL,
  alias_device_id TEXT NOT NULL,
  target_device_id TEXT NOT NULL,
  absorbed_host_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, alias_device_id)
);

CREATE TABLE IF NOT EXISTS machines (
  machine_id TEXT PRIMARY KEY,
  owner_account_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  status TEXT NOT NULL,
  device_token_hash TEXT UNIQUE NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cli_slots (
  user_id TEXT PRIMARY KEY,
  payload_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS synced_layouts (
  user_id TEXT NOT NULL,
  layout_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, layout_id)
);

CREATE TABLE IF NOT EXISTS file_hub_configs (
  user_id TEXT PRIMARY KEY,
  payload_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS network_policies (
  user_id TEXT PRIMARY KEY,
  payload_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS quick_phrases (
  user_id TEXT NOT NULL,
  phrase_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, phrase_id)
);

CREATE TABLE IF NOT EXISTS remote_window_shortcuts (
  user_id TEXT PRIMARY KEY,
  payload_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL DEFAULT 0,
  updated_by_device_id TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_user_id TEXT NOT NULL,
  actor_username TEXT NOT NULL,
  action TEXT NOT NULL,
  target_user_id TEXT NOT NULL DEFAULT '',
  target_device_id TEXT NOT NULL DEFAULT '',
  detail_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_devices_user_updated ON devices(user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_device_aliases_target ON device_aliases(user_id, target_device_id);
CREATE INDEX IF NOT EXISTS idx_machines_owner ON machines(owner_account_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_target_created ON audit_logs(target_user_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_user_mappings_username ON user_mappings(username);
`;

function stableNow(): string {
  return new Date().toISOString();
}

function randomHex(bytes = 16): string {
  return randomBytes(bytes).toString('hex');
}

function hashDeviceToken(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function mapUserRow(row: RawUserRow): RelayUserMapping {
  return {
    userId: row.user_id,
    casdoorSub: row.casdoor_sub ?? null,
    username: row.username,
    email: row.email,
    role: normalizeRole(row.role),
    maxDevices: row.max_devices ?? null,
    disabled: row.disabled === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toPublicUser(mapping: RelayUserMapping): TraversalRelayPublicUser {
  return {
    id: mapping.userId,
    username: mapping.username,
    createdAt: mapping.createdAt,
  };
}

function mapDeviceSnapshot(row: RawDeviceRow): RelaySqliteDeviceSnapshot {
  const clientConnected = row.client_connected === 1;
  const daemonConnected = row.daemon_connected === 1;
  return {
    deviceId: row.device_id,
    deviceName: row.device_name,
    alias: row.alias,
    note: row.note,
    platform: row.platform,
    appVersion: row.app_version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastSeenAt: row.last_seen_at,
    online: clientConnected || daemonConnected,
    client: {
      connected: clientConnected,
      lastSeenAt: row.client_last_seen_at,
    },
    daemon: {
      connected: daemonConnected,
      lastSeenAt: row.daemon_last_seen_at,
      hostId: row.daemon_host_id,
      version: row.daemon_version,
    },
  };
}

function mapDirectoryDevice(row: RawDeviceRow): RelayDirectoryDevice {
  const daemonConnected = row.daemon_connected === 1;
  const endpoints = normalizeRelayEndpointCandidates(
    parseJsonArray<RelayEndpointCandidate>(row.daemon_endpoints_json),
    row.updated_at,
  );
  const sessions = normalizeRelayTmuxSessionSnapshots(
    parseJsonArray<RelayTmuxSessionSnapshot>(row.daemon_sessions_json),
    row.updated_at,
  );
  const apps = row.daemon_apps_json === null
    ? undefined
    : normalizeRelayRegisteredApps(
        parseJsonArray<RelayRegisteredApp>(row.daemon_apps_json),
        row.updated_at,
      );
  const projection = RELAY_DAEMON_DIRECTORY_PROJECTION_CHIPS.run(
    RELAY_DAEMON_DIRECTORY_PROJECTION_TABLE,
    {
      daemonHostId: row.daemon_host_id,
      daemonConnected,
      appCount: apps?.length ?? 0,
    },
  );
  const daemon: RelayDirectoryDaemon | null = projection.mode !== 'no-daemon'
    ? {
        hostId: row.daemon_host_id,
        version: row.daemon_version,
        presence: {
          connected: daemonConnected,
          lastSeenAt: row.daemon_last_seen_at,
        },
        endpoints: projection.includeEndpoints ? endpoints.map((entry) => ({ ...entry })) : [],
        sessions: projection.includeSessions ? sessions.map((entry) => ({ ...entry })) : [],
        ...(projection.includeApps && apps
          ? { apps: apps.map((app) => ({ ...app, capabilities: [...app.capabilities] })) }
          : {}),
        lastPublishedAt: row.daemon_directory_published_at || row.daemon_last_seen_at,
      }
    : null;
  return {
    deviceId: row.device_id,
    deviceName: row.device_name,
    platform: row.platform,
    appVersion: row.app_version,
    client: {
      connected: row.client_connected === 1,
      lastSeenAt: row.client_last_seen_at,
    },
    daemon,
  };
}

function mapMachineRecord(row: RawMachineRow): TraversalRelayMachineRecord {
  return {
    machineId: row.machine_id,
    ownerAccountId: row.owner_account_id,
    deviceId: row.device_id,
    displayName: row.display_name,
    status: row.status === 'revoked' ? 'revoked' : 'active',
    deviceTokenHash: row.device_token_hash,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapAliasRow(row: RawAliasRow): RelayDeviceAliasRecord {
  return {
    userId: row.user_id,
    aliasDeviceId: row.alias_device_id,
    targetDeviceId: row.target_device_id,
    absorbedHostId: row.absorbed_host_id,
    createdAt: row.created_at,
  };
}

function mapAuditRow(row: RawAuditRow): RelayAuditLogEntry {
  const detail = safeParseJson<unknown>(row.detail_json, {});
  return {
    id: Number(row.id),
    actorUserId: row.actor_user_id,
    actorUsername: row.actor_username,
    action: row.action,
    targetUserId: row.target_user_id,
    targetDeviceId: row.target_device_id,
    detail: isRecord(detail) ? detail : {},
    createdAt: row.created_at,
  };
}

function assertMachineOutcome(outcome: {
  readonly errorStatus: number | null;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
}): void {
  const hasError = outcome.errorStatus !== null && Boolean(outcome.errorCode && outcome.errorMessage);
  assertCondition(
    !hasError,
    () => new MachineIdentityError(outcome.errorStatus ?? 400, outcome.errorCode ?? 'machine_error', outcome.errorMessage ?? 'machine error'),
  );
}

function cloneSlot(slot: SyncedSlot): SyncedSlot {
  return {
    slot: slot.slot,
    server: {
      deviceId: slot.server.deviceId,
      daemonHostId: slot.server.daemonHostId,
      displayName: slot.server.displayName,
    },
    session: {
      backend: slot.session.backend,
      stableId: slot.session.stableId,
      name: slot.session.name,
    },
    widthMode: slot.widthMode,
    ...(slot.alias !== undefined ? { alias: slot.alias } : {}),
  };
}

function configuredSlotState(slots: readonly SyncedSlot[]): CloudSlotState {
  return { configured: true, slots: slots.map(cloneSlot) };
}

function ensureParentDir(dbPath: string): void {
  void (dbPath !== ':memory:' && mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 }));
}

function mergeDeviceRowAccumulator(
  acc: {
    daemonHostId: string;
    daemonVersion: string;
    daemonPublishedAt: string;
    daemonEndpointsJson: string;
    daemonSessionsJson: string;
    daemonAppsJson: string | null;
    deviceName: string;
    platform: string;
    appVersion: string;
    lastSeenAt: string;
    clientLastSeenAt: string;
    daemonLastSeenAt: string;
    clientConnected: number;
    daemonConnected: number;
  },
  src: RawDeviceRow,
) {
  return {
    deviceName: acc.deviceName || src.device_name,
    platform: acc.platform || src.platform,
    appVersion: acc.appVersion || src.app_version,
    daemonHostId: acc.daemonHostId || src.daemon_host_id,
    daemonVersion: acc.daemonVersion || src.daemon_version,
    daemonPublishedAt: acc.daemonPublishedAt || src.daemon_directory_published_at,
    daemonEndpointsJson: hasNonEmptyJsonArray(acc.daemonEndpointsJson)
      ? acc.daemonEndpointsJson
      : (hasNonEmptyJsonArray(src.daemon_endpoints_json) ? src.daemon_endpoints_json : acc.daemonEndpointsJson),
    daemonSessionsJson: hasNonEmptyJsonArray(acc.daemonSessionsJson)
      ? acc.daemonSessionsJson
      : (hasNonEmptyJsonArray(src.daemon_sessions_json) ? src.daemon_sessions_json : acc.daemonSessionsJson),
    daemonAppsJson: acc.daemonAppsJson !== null ? acc.daemonAppsJson : src.daemon_apps_json,
    lastSeenAt: latestTimestamp(acc.lastSeenAt, src.last_seen_at),
    clientLastSeenAt: latestTimestamp(acc.clientLastSeenAt, src.client_last_seen_at),
    daemonLastSeenAt: latestTimestamp(acc.daemonLastSeenAt, src.daemon_last_seen_at),
    clientConnected: Math.max(acc.clientConnected, src.client_connected),
    daemonConnected: Math.max(acc.daemonConnected, src.daemon_connected),
  };
}

export class RelaySqliteStore {
  private readonly db: SqliteDatabaseSync;
  private readonly defaultMaxDevices: number;
  private readonly enrollChallenges = new Map<string, PendingMachineChallenge>();
  private readonly possessionChallenges = new Map<string, PendingMachineChallenge>();
  private closed = false;
  private transactionDepth = 0;

  public constructor(
    public readonly path: string,
    options: RelaySqliteStoreOptions = {},
  ) {
    ensureParentDir(path);
    this.defaultMaxDevices = options.defaultMaxDevices ?? DEFAULT_MAX_DEVICES;
    const { DatabaseSync } = loadNodeSqlite();
    this.db = new DatabaseSync(path);
    this.db.exec(SCHEMA_SQL);
    void (
      options.resetPresenceOnOpen !== false &&
      this.db.exec('UPDATE devices SET client_connected = 0, daemon_connected = 0 WHERE client_connected != 0 OR daemon_connected != 0')
    );
  }

  public close(): void {
    const shouldClose = !this.closed;
    this.closed = true;
    void (shouldClose && this.db.close());
  }

  public withTransaction<T>(fn: () => T): T {
    const isOuter = this.transactionDepth === 0;
    const savepoint = `sp_${this.transactionDepth}`;
    this.db.exec(isOuter ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${savepoint}`);
    this.transactionDepth += 1;
    try {
      const result = fn();
      this.transactionDepth -= 1;
      this.db.exec(isOuter ? 'COMMIT' : `RELEASE SAVEPOINT ${savepoint}`);
      return result;
    } catch (error) {
      this.transactionDepth -= 1;
      try {
        this.db.exec(isOuter ? 'ROLLBACK' : `ROLLBACK TO SAVEPOINT ${savepoint}; RELEASE SAVEPOINT ${savepoint}`);
      } catch {
        // Keep the original transaction failure.
      }
      return failWith(error instanceof Error ? error : new Error(String(error)));
    }
  }

  private countDevicesForUser(userId: string): number {
    const row = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM devices WHERE user_id = ?')
      .get(userId) as { cnt: number } | undefined;
    return Number(row?.cnt ?? 0);
  }

  private getUserRow(userId: string): RawUserRow | null {
    const row = this.db
      .prepare('SELECT * FROM user_mappings WHERE user_id = ?')
      .get(userId) as RawUserRow | undefined;
    return row ?? null;
  }

  private requireUserRow(userId: string): RawUserRow {
    return requireValue(this.getUserRow(userId), () => new Error(`user ${userId} not found`));
  }

  private getDeviceRow(userId: string, deviceId: string): RawDeviceRow | null {
    const row = this.db
      .prepare('SELECT * FROM devices WHERE user_id = ? AND device_id = ?')
      .get(userId, deviceId) as RawDeviceRow | undefined;
    return row ?? null;
  }

  private ensureDeviceSlotWithinQuota(user: RawUserRow, deviceId: string, now: string): RawDeviceRow {
    const existing = this.getDeviceRow(user.user_id, deviceId);
    const used = existing ? 0 : this.countDevicesForUser(user.user_id);
    const quota = computeQuotaStatus(normalizeRole(user.role), user.max_devices ?? null, used, this.defaultMaxDevices);
    const action: SqliteDeviceQuotaAction = decideDeviceQuotaAdmission({
      hasExistingDevice: Boolean(existing),
      accountDisabled: user.disabled === 1,
      unlimited: quota.unlimited,
      used,
      limit: quota.limit,
    });
    const handlers: Record<SqliteDeviceQuotaAction, () => RawDeviceRow> = {
      ALLOW_EXISTING: () => existing!,
      REJECT_DISABLED: () => failWith(new Error(`user ${user.user_id} is disabled`)),
      REJECT_QUOTA_EXCEEDED: () => failWith(new DeviceQuotaExceededError(used, quota.limit ?? 0)),
      ALLOW_INSERT: () => {
        this.db
          .prepare('INSERT INTO devices (user_id, device_id, created_at, updated_at, last_seen_at) VALUES (?, ?, ?, ?, ?)')
          .run(user.user_id, deviceId, now, now, now);
        return this.getDeviceRow(user.user_id, deviceId)!;
      },
    };
    return handlers[action]();
  }

  private applyIdentityPatch(
    userId: string,
    deviceId: string,
    input: { deviceName?: string; platform?: string; appVersion?: string },
  ): void {
    const updates: ReadonlyArray<[string, string]> = [
      ['device_name', asTrimmedString(input.deviceName)],
      ['platform', asTrimmedString(input.platform)],
      ['app_version', asTrimmedString(input.appVersion)],
    ];
    updates
      .filter(([, value]) => value.length > 0)
      .forEach(([column, value]) => {
        this.db.prepare(`UPDATE devices SET ${column} = ? WHERE user_id = ? AND device_id = ?`).run(value, userId, deviceId);
      });
  }

  private assertDeviceMutation(deviceIdRaw: string, userId: string, existing: RawDeviceRow | null): RawDeviceRow {
    const action: SqliteDeviceMutationAction = decideDeviceMutationAdmission({
      hasDeviceId: Boolean(deviceIdRaw),
      deviceExists: Boolean(existing),
      ownerMatches: existing ? existing.user_id === userId : true,
    });
    const handlers: Record<SqliteDeviceMutationAction, () => RawDeviceRow> = {
      REJECT_EMPTY_ID: () => failWith(new RelayDeviceNotFoundError(deviceIdRaw)),
      REJECT_NOT_FOUND: () => failWith(new RelayDeviceNotFoundError(deviceIdRaw)),
      REJECT_WRONG_OWNER: () => failWith(new RelayDeviceNotFoundError(deviceIdRaw)),
      ALLOW: () => existing!,
    };
    return handlers[action]();
  }

  // --- User mappings & quotas ---

  public upsertUserMapping(input: UpsertUserMappingInput): RelayUserMapping {
    const userId = input.userId.trim();
    const username = normalizeKey(input.username);
    assertCondition(Boolean(userId), () => new Error('userId is required'));
    assertCondition(Boolean(username), () => new Error('username is required'));
    const existing = this.getUserRow(userId);
    const now = input.updatedAt?.trim() || stableNow();
    const createdAt = existing?.created_at ?? input.createdAt?.trim() ?? now;
    const casdoorSub = input.casdoorSub === undefined
      ? (existing?.casdoor_sub ?? null)
      : (input.casdoorSub?.trim() || null);
    const email = input.email === undefined
      ? (existing?.email ?? '')
      : normalizeKey(input.email);
    const role = input.role === undefined
      ? normalizeRole(existing?.role)
      : normalizeRole(input.role);
    const maxDevices = input.maxDevices === undefined
      ? (existing?.max_devices ?? null)
      : normalizeMaxDevices(input.maxDevices);
    const disabled = input.disabled === undefined
      ? (existing?.disabled ?? 0)
      : (input.disabled ? 1 : 0);

    this.db
      .prepare(`
        INSERT INTO user_mappings (
          user_id, casdoor_sub, username, email, role, max_devices, disabled, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET
          casdoor_sub = excluded.casdoor_sub,
          username = excluded.username,
          email = excluded.email,
          role = excluded.role,
          max_devices = excluded.max_devices,
          disabled = excluded.disabled,
          updated_at = excluded.updated_at
      `)
      .run(userId, casdoorSub, username, email, role, maxDevices, disabled, createdAt, now);

    return mapUserRow(this.getUserRow(userId)!);
  }

  public getUserMapping(userId: string): RelayUserMapping | null {
    const row = this.getUserRow(userId.trim());
    return row ? mapUserRow(row) : null;
  }

  public getUserMappingByCasdoorSub(sub: string): RelayUserMapping | null {
    const normalized = sub.trim();
    const row = normalized
      ? (this.db.prepare('SELECT * FROM user_mappings WHERE casdoor_sub = ?').get(normalized) as RawUserRow | undefined)
      : undefined;
    return row ? mapUserRow(row) : null;
  }

  public getUserMappingByUsername(username: string): RelayUserMapping | null {
    const normalized = normalizeKey(username);
    const row = normalized
      ? (this.db.prepare('SELECT * FROM user_mappings WHERE LOWER(username) = ? ORDER BY updated_at DESC LIMIT 1').get(normalized) as RawUserRow | undefined)
      : undefined;
    return row ? mapUserRow(row) : null;
  }

  public setUserQuota(userId: string, maxDevices: number | null): RelayUserMapping {
    const normalizedMax = normalizeMaxDevices(maxDevices);
    const existing = this.requireUserRow(userId.trim());
    const now = stableNow();
    this.db
      .prepare('UPDATE user_mappings SET max_devices = ?, updated_at = ? WHERE user_id = ?')
      .run(normalizedMax, now, existing.user_id);
    return mapUserRow(this.getUserRow(existing.user_id)!);
  }

  public getDeviceQuotaStatus(userId: string, defaultMaxDevices = this.defaultMaxDevices): DeviceQuotaStatus {
    const user = this.requireUserRow(userId.trim());
    const used = this.countDevicesForUser(user.user_id);
    return computeQuotaStatus(normalizeRole(user.role), user.max_devices ?? null, used, defaultMaxDevices);
  }

  public listAdminUsers(defaultMaxDevices = this.defaultMaxDevices): AdminUserSummary[] {
    const rows = this.db
      .prepare(`
        SELECT
          u.*,
          COUNT(d.device_id) AS device_count,
          SUM(CASE WHEN d.client_connected = 1 OR d.daemon_connected = 1 THEN 1 ELSE 0 END) AS online_count,
          COALESCE(MAX(d.last_seen_at), '') AS last_seen_at
        FROM user_mappings u
        LEFT JOIN devices d ON d.user_id = u.user_id
        GROUP BY u.user_id
        ORDER BY u.role ASC, u.username ASC
      `)
      .all<RawAdminUserRow>();

    return rows.map((row) => {
      const role = normalizeRole(row.role);
      const maxDevices = row.max_devices ?? null;
      const quota = computeQuotaStatus(role, maxDevices, Number(row.device_count ?? 0), defaultMaxDevices);
      return {
        userId: row.user_id,
        casdoorSub: row.casdoor_sub ?? null,
        username: row.username,
        email: row.email,
        role,
        maxDevices,
        effectiveLimit: quota.limit,
        unlimited: quota.unlimited,
        disabled: row.disabled === 1,
        deviceCount: Number(row.device_count ?? 0),
        onlineCount: Number(row.online_count ?? 0),
        lastSeenAt: row.last_seen_at || '',
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      };
    });
  }

  public listAllDevices(filter: { userId?: string; search?: string } = {}): AdminDeviceSnapshot[] {
    const userFilter = asTrimmedString(filter.userId);
    const searchFilter = asTrimmedString(filter.search).toLowerCase();
    const like = `%${searchFilter}%`;
    const clauses: ReadonlyArray<[boolean, string, string[]]> = [
      [Boolean(userFilter), 'd.user_id = ?', [userFilter]],
      [Boolean(searchFilter), '(LOWER(d.device_id) LIKE ? OR LOWER(d.device_name) LIKE ? OR LOWER(d.alias) LIKE ? OR LOWER(d.note) LIKE ? OR LOWER(u.username) LIKE ?)', [like, like, like, like, like]],
    ];
    const active = clauses.filter(([enabled]) => enabled);
    const whereClause = active.length > 0 ? `WHERE ${active.map(([, sql]) => sql).join(' AND ')}` : '';
    const params = active.flatMap(([, , values]) => values);
    const rows = this.db
      .prepare(`
        SELECT d.*, u.username, u.email
        FROM devices d
        LEFT JOIN user_mappings u ON u.user_id = d.user_id
        ${whereClause}
        ORDER BY d.updated_at DESC, d.device_id ASC
      `)
      .all<RawAdminDeviceRow>(...params);

    return rows.map((row) => ({
      ...mapDeviceSnapshot(row),
      userId: row.user_id,
      username: row.username ?? '',
      email: row.email ?? '',
    }));
  }

  // --- Device aliases ---

  public resolveCanonicalDeviceId(userId: string, rawDeviceId: string): string {
    const trimmed = rawDeviceId.trim();
    const row = trimmed
      ? (this.db.prepare('SELECT target_device_id FROM device_aliases WHERE user_id = ? AND alias_device_id = ?').get(userId, trimmed) as { target_device_id: string } | undefined)
      : undefined;
    return row ? row.target_device_id : trimmed;
  }

  public listDeviceAliases(userId: string): RelayDeviceAliasRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM device_aliases WHERE user_id = ? ORDER BY created_at DESC, alias_device_id ASC')
      .all<RawAliasRow>(userId);
    return rows.map(mapAliasRow);
  }

  // --- Devices & directory ---

  public upsertSeedDevice(input: SeedDeviceInput): RelaySqliteDeviceSnapshot {
    const deviceId = input.deviceId.trim();
    assertCondition(Boolean(deviceId), () => new Error('deviceId is required'));
    return this.withTransaction(() => {
      this.requireUserRow(input.userId);
      const now = input.updatedAt?.trim() || stableNow();
      const createdAt = input.createdAt?.trim() || now;
      const lastSeenAt = input.lastSeenAt?.trim() || now;
      const endpoints = normalizeRelayEndpointCandidates(input.daemonEndpoints, now);
      const sessions = normalizeRelayTmuxSessionSnapshots(input.daemonSessions, now);
      const appsJson = input.daemonApps === undefined
        ? null
        : JSON.stringify(normalizeRelayRegisteredApps(input.daemonApps, now));

      this.db
        .prepare(`
          INSERT INTO devices (
            user_id, device_id, device_name, alias, note, platform, app_version,
            created_at, updated_at, last_seen_at,
            client_connected, client_last_seen_at,
            daemon_connected, daemon_last_seen_at, daemon_host_id, daemon_version,
            daemon_directory_published_at, daemon_endpoints_json, daemon_sessions_json, daemon_apps_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(user_id, device_id) DO UPDATE SET
            device_name = excluded.device_name,
            alias = excluded.alias,
            note = excluded.note,
            platform = excluded.platform,
            app_version = excluded.app_version,
            updated_at = excluded.updated_at,
            last_seen_at = excluded.last_seen_at,
            client_connected = excluded.client_connected,
            client_last_seen_at = excluded.client_last_seen_at,
            daemon_connected = excluded.daemon_connected,
            daemon_last_seen_at = excluded.daemon_last_seen_at,
            daemon_host_id = excluded.daemon_host_id,
            daemon_version = excluded.daemon_version,
            daemon_directory_published_at = excluded.daemon_directory_published_at,
            daemon_endpoints_json = excluded.daemon_endpoints_json,
            daemon_sessions_json = excluded.daemon_sessions_json,
            daemon_apps_json = excluded.daemon_apps_json
        `)
        .run(
          input.userId,
          deviceId,
          (input.deviceName ?? '').trim(),
          (input.alias ?? '').trim(),
          (input.note ?? '').trim(),
          (input.platform ?? '').trim(),
          (input.appVersion ?? '').trim(),
          createdAt,
          now,
          lastSeenAt,
          input.clientConnected ? 1 : 0,
          input.clientLastSeenAt ?? '',
          input.daemonConnected ? 1 : 0,
          input.daemonLastSeenAt ?? '',
          (input.daemonHostId ?? '').trim(),
          (input.daemonVersion ?? '').trim(),
          input.daemonDirectoryPublishedAt ?? '',
          JSON.stringify(endpoints),
          JSON.stringify(sessions),
          appsJson,
        );
      return mapDeviceSnapshot(this.getDeviceRow(input.userId, deviceId)!);
    });
  }

  private withPresenceDevice<T>(
    options: { userId: string; deviceId: string; deviceName?: string; platform?: string; appVersion?: string },
    apply: (ctx: { userId: string; canonicalId: string; existing: RawDeviceRow; now: string }) => T,
  ): T {
    const rawDeviceId = options.deviceId.trim();
    assertCondition(Boolean(rawDeviceId), () => new Error('deviceId is required'));
    const now = stableNow();
    return this.withTransaction(() => {
      const user = this.requireUserRow(options.userId);
      const canonicalId = this.resolveCanonicalDeviceId(user.user_id, rawDeviceId);
      const existing = this.ensureDeviceSlotWithinQuota(user, canonicalId, now);
      this.applyIdentityPatch(user.user_id, canonicalId, options);
      return apply({ userId: user.user_id, canonicalId, existing, now });
    });
  }

  public setClientConnected(options: {
    userId: string;
    deviceId: string;
    deviceName?: string;
    platform?: string;
    appVersion?: string;
    connected: boolean;
  }): RelaySqliteDeviceSnapshot {
    return this.withPresenceDevice(options, ({ userId, canonicalId, now }) => {
      this.db
        .prepare('UPDATE devices SET client_connected = ?, client_last_seen_at = ?, updated_at = ?, last_seen_at = ? WHERE user_id = ? AND device_id = ?')
        .run(options.connected ? 1 : 0, now, now, now, userId, canonicalId);
      return mapDeviceSnapshot(this.getDeviceRow(userId, canonicalId)!);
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
  }): RelayDirectoryDevice {
    const hostId = options.hostId.trim();
    assertCondition(Boolean(hostId), () => new Error('hostId is required'));
    return this.withPresenceDevice(options, ({ userId, canonicalId, existing, now }) => {
      const publishedAt = options.publishedAt?.trim() || now;
      const daemonVersion = asTrimmedString(options.daemonVersion) || existing.daemon_version;
      const endpointsJson = JSON.stringify(normalizeRelayEndpointCandidates(options.endpoints, publishedAt));
      const sessionsJson = JSON.stringify(normalizeRelayTmuxSessionSnapshots(options.sessions, publishedAt));
      const appsJson = options.apps !== undefined
        ? JSON.stringify(normalizeRelayRegisteredApps(options.apps, publishedAt))
        : existing.daemon_apps_json;
      this.db
        .prepare(`
          UPDATE devices
          SET daemon_connected = 1,
              daemon_host_id = ?,
              daemon_version = ?,
              daemon_last_seen_at = ?,
              daemon_directory_published_at = ?,
              daemon_endpoints_json = ?,
              daemon_sessions_json = ?,
              daemon_apps_json = ?,
              updated_at = ?,
              last_seen_at = ?
          WHERE user_id = ? AND device_id = ?
        `)
        .run(hostId, daemonVersion, now, publishedAt, endpointsJson, sessionsJson, appsJson, now, now, userId, canonicalId);
      return mapDirectoryDevice(this.getDeviceRow(userId, canonicalId)!);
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
  }): RelaySqliteDeviceSnapshot {
    const hostId = options.hostId.trim();
    assertCondition(Boolean(hostId), () => new Error('hostId is required'));
    return this.withPresenceDevice(options, ({ userId, canonicalId, existing, now }) => {
      const daemonVersion = asTrimmedString(options.daemonVersion) || existing.daemon_version;
      this.db
        .prepare('UPDATE devices SET daemon_connected = ?, daemon_host_id = ?, daemon_version = ?, daemon_last_seen_at = ?, updated_at = ?, last_seen_at = ? WHERE user_id = ? AND device_id = ?')
        .run(options.connected ? 1 : 0, hostId, daemonVersion, now, now, now, userId, canonicalId);
      return mapDeviceSnapshot(this.getDeviceRow(userId, canonicalId)!);
    });
  }

  public clearOtherDaemonHostBindings(options: {
    userId: string;
    deviceId: string;
    hostId: string;
  }): boolean {
    const rawDeviceId = options.deviceId.trim();
    const hostId = options.hostId.trim();
    this.requireUserRow(options.userId);
    const runUpdate = (): boolean => {
      const canonicalId = this.resolveCanonicalDeviceId(options.userId, rawDeviceId);
      const now = stableNow();
      const result = this.db
        .prepare(`
          UPDATE devices
          SET daemon_connected = 0,
              daemon_last_seen_at = '',
              daemon_host_id = '',
              daemon_version = '',
              daemon_directory_published_at = '',
              daemon_endpoints_json = '[]',
              daemon_sessions_json = '[]',
              updated_at = ?,
              last_seen_at = ?
          WHERE user_id = ?
            AND device_id != ?
            AND daemon_host_id = ?
            AND daemon_connected = 1
        `)
        .run(now, now, options.userId, canonicalId, hostId);
      return Number(result.changes) > 0;
    };
    return Boolean(rawDeviceId && hostId) && runUpdate();
  }

  public updateDeviceMeta(options: {
    userId: string;
    deviceId: string;
    deviceName?: string;
    alias?: string;
    note?: string;
  }): RelaySqliteDeviceSnapshot {
    const rawDeviceId = options.deviceId.trim();
    const now = stableNow();
    return this.withTransaction(() => {
      this.requireUserRow(options.userId);
      const canonicalId = rawDeviceId ? this.resolveCanonicalDeviceId(options.userId, rawDeviceId) : '';
      const existing = this.assertDeviceMutation(
        rawDeviceId,
        options.userId,
        canonicalId ? this.getDeviceRow(options.userId, canonicalId) : null,
      );
      const deviceName = options.deviceName === undefined ? existing.device_name : options.deviceName.trim();
      const alias = options.alias === undefined ? existing.alias : options.alias.trim();
      const note = options.note === undefined ? existing.note : options.note.trim();
      this.db
        .prepare('UPDATE devices SET device_name = ?, alias = ?, note = ?, updated_at = ? WHERE user_id = ? AND device_id = ?')
        .run(deviceName, alias, note, now, options.userId, canonicalId);
      return mapDeviceSnapshot(this.getDeviceRow(options.userId, canonicalId)!);
    });
  }

  public deleteDevice(options: {
    userId: string;
    deviceId: string;
  }): DeleteDeviceResult {
    const rawDeviceId = options.deviceId.trim();
    return this.withTransaction(() => {
      this.requireUserRow(options.userId);
      const canonicalId = rawDeviceId ? this.resolveCanonicalDeviceId(options.userId, rawDeviceId) : '';
      const existing = this.assertDeviceMutation(
        rawDeviceId,
        options.userId,
        canonicalId ? this.getDeviceRow(options.userId, canonicalId) : null,
      );
      const aliases = this.db
        .prepare('SELECT alias_device_id FROM device_aliases WHERE user_id = ? AND target_device_id = ?')
        .all<{ alias_device_id: string }>(options.userId, canonicalId);
      const removedIds = new Set<string>([canonicalId, ...aliases.map((row) => row.alias_device_id)]);
      this.db.prepare('DELETE FROM devices WHERE user_id = ? AND device_id = ?').run(options.userId, canonicalId);
      this.db
        .prepare('DELETE FROM device_aliases WHERE user_id = ? AND (target_device_id = ? OR alias_device_id = ?)')
        .run(options.userId, canonicalId, canonicalId);
      const detachedSlots = this.detachSlotsReferencingDevices(options.userId, removedIds);
      return {
        deletedDeviceId: canonicalId,
        detachedSlots,
        hadHostId: Boolean(existing.daemon_host_id),
      };
    });
  }

  private detachSlotsReferencingDevices(userId: string, deviceIds: ReadonlySet<string>): number {
    const row = this.db
      .prepare('SELECT payload_json FROM cli_slots WHERE user_id = ?')
      .get(userId) as { payload_json: string } | undefined;
    const apply = (payloadJson: string): number => {
      const slots = parseJsonArray<SyncedSlot>(payloadJson);
      const kept = slots.filter((slot) => !deviceIds.has(slot.server.deviceId));
      const detached = slots.length - kept.length;
      void (
        detached > 0 &&
        this.db.prepare('UPDATE cli_slots SET payload_json = ?, updated_at = ? WHERE user_id = ?').run(JSON.stringify(kept), stableNow(), userId)
      );
      return detached;
    };
    return row ? apply(row.payload_json) : 0;
  }

  public mergeDevices(options: {
    userId: string;
    targetDeviceId: string;
    sourceDeviceIds: readonly string[];
  }): MergeDevicesResult {
    const targetId = options.targetDeviceId.trim();
    const uniqueSources = Array.from(new Set(options.sourceDeviceIds.map(asTrimmedString).filter(Boolean)));
    const now = stableNow();
    return this.withTransaction(() => {
      this.requireUserRow(options.userId);
      const targetRow = targetId ? this.getDeviceRow(options.userId, targetId) : null;
      const sourceEntries = uniqueSources.map((sourceId) => ({ sourceId, row: this.getDeviceRow(options.userId, sourceId) }));
      const missingSource = sourceEntries.find((entry) => entry.row === null);
      const crossAccount = sourceEntries.some((entry) => entry.row !== null && entry.row.user_id !== options.userId);
      const action: SqliteDeviceMergeAction = decideDeviceMergePlan({
        hasTargetId: Boolean(targetId),
        hasSources: uniqueSources.length > 0,
        includesSelf: uniqueSources.includes(targetId),
        targetExists: Boolean(targetRow),
        allSourcesExist: !missingSource,
        crossAccountMismatch: crossAccount,
      });
      const guards: Record<SqliteDeviceMergeAction, () => MergeDevicesResult> = {
        REJECT_MISSING_TARGET: () => failWith(new RelayDeviceMergeError('targetDeviceId is required')),
        REJECT_EMPTY_SOURCES: () => failWith(new RelayDeviceMergeError('sourceDeviceIds must contain at least one deviceId')),
        REJECT_SELF_MERGE: () => failWith(new RelayDeviceMergeError('sourceDeviceIds must not include targetDeviceId')),
        REJECT_TARGET_NOT_FOUND: () => failWith(new RelayDeviceNotFoundError(targetId)),
        REJECT_SOURCE_NOT_FOUND: () => failWith(new RelayDeviceNotFoundError(missingSource?.sourceId ?? '')),
        REJECT_CROSS_ACCOUNT: () => failWith(new RelayDeviceMergeError('sourceDeviceIds must belong to the same account')),
        MERGE: () => {
          const validTarget = targetRow!;
          const sourceRows = sourceEntries.map((entry) => entry.row!);
          const sortedSources = [...sourceRows].sort(
            (left, right) =>
              right.last_seen_at.localeCompare(left.last_seen_at)
              || right.daemon_last_seen_at.localeCompare(left.daemon_last_seen_at),
          );
          const merged = sortedSources.reduce(mergeDeviceRowAccumulator, {
            daemonHostId: validTarget.daemon_host_id,
            daemonVersion: validTarget.daemon_version,
            daemonPublishedAt: validTarget.daemon_directory_published_at,
            daemonEndpointsJson: validTarget.daemon_endpoints_json,
            daemonSessionsJson: validTarget.daemon_sessions_json,
            daemonAppsJson: validTarget.daemon_apps_json,
            deviceName: validTarget.device_name,
            platform: validTarget.platform,
            appVersion: validTarget.app_version,
            lastSeenAt: validTarget.last_seen_at,
            clientLastSeenAt: validTarget.client_last_seen_at,
            daemonLastSeenAt: validTarget.daemon_last_seen_at,
            clientConnected: validTarget.client_connected,
            daemonConnected: validTarget.daemon_connected,
          });
          this.db
            .prepare(`
              UPDATE devices
              SET device_name = ?,
                  platform = ?,
                  app_version = ?,
                  updated_at = ?,
                  last_seen_at = ?,
                  client_connected = ?,
                  client_last_seen_at = ?,
                  daemon_connected = ?,
                  daemon_last_seen_at = ?,
                  daemon_host_id = ?,
                  daemon_version = ?,
                  daemon_directory_published_at = ?,
                  daemon_endpoints_json = ?,
                  daemon_sessions_json = ?,
                  daemon_apps_json = ?
              WHERE user_id = ? AND device_id = ?
            `)
            .run(
              merged.deviceName,
              merged.platform,
              merged.appVersion,
              now,
              merged.lastSeenAt,
              merged.clientConnected,
              merged.clientLastSeenAt,
              merged.daemonConnected,
              merged.daemonLastSeenAt,
              merged.daemonHostId,
              merged.daemonVersion,
              merged.daemonPublishedAt,
              merged.daemonEndpointsJson,
              merged.daemonSessionsJson,
              merged.daemonAppsJson,
              options.userId,
              targetId,
            );
          const absorbedHostIds = Array.from(new Set(sourceRows.map((src) => src.daemon_host_id).filter(Boolean)));
          const sourceById = new Map<string, RawDeviceRow>(sourceRows.map((row) => [row.device_id, row]));
          sourceRows.forEach((src) => {
            this.db.prepare('UPDATE device_aliases SET target_device_id = ? WHERE user_id = ? AND target_device_id = ?').run(targetId, options.userId, src.device_id);
            this.db.prepare('DELETE FROM device_aliases WHERE user_id = ? AND alias_device_id = ?').run(options.userId, targetId);
            this.db
              .prepare(`
                INSERT INTO device_aliases (user_id, alias_device_id, target_device_id, absorbed_host_id, created_at)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(user_id, alias_device_id) DO UPDATE SET
                  target_device_id = excluded.target_device_id,
                  absorbed_host_id = excluded.absorbed_host_id,
                  created_at = excluded.created_at
              `)
              .run(options.userId, src.device_id, targetId, src.daemon_host_id, now);
            this.db.prepare('UPDATE machines SET device_id = ?, updated_at = ? WHERE owner_account_id = ? AND device_id = ?').run(targetId, now, options.userId, src.device_id);
            this.db.prepare('DELETE FROM devices WHERE user_id = ? AND device_id = ?').run(options.userId, src.device_id);
          });
          const rewrittenSlotCount = this.rewriteSlotsForMerge(
            options.userId,
            targetId,
            merged.daemonHostId,
            Boolean(validTarget.daemon_host_id),
            validTarget.daemon_last_seen_at,
            sourceById,
            now,
          );
          return {
            targetDevice: mapDeviceSnapshot(this.getDeviceRow(options.userId, targetId)!),
            mergedSourceIds: uniqueSources,
            absorbedHostIds,
            rewrittenSlotCount,
          };
        },
      };
      return guards[action]();
    });
  }

  private rewriteSlotsForMerge(
    userId: string,
    targetId: string,
    mergedHostId: string,
    targetHadHostId: boolean,
    targetDaemonTime: string,
    sourceById: ReadonlyMap<string, RawDeviceRow>,
    now: string,
  ): number {
    const row = this.db
      .prepare('SELECT payload_json FROM cli_slots WHERE user_id = ?')
      .get(userId) as { payload_json: string } | undefined;
    const apply = (payloadJson: string): number => {
      const slots = parseJsonArray<SyncedSlot>(payloadJson);
      const rewritten = slots.filter((slot) => sourceById.has(slot.server.deviceId)).length;
      const nextSlots = slots.map((slot) => {
        const sourceRow = sourceById.get(slot.server.deviceId);
        const shouldUpdateHostId = Boolean(
          sourceRow
          && mergedHostId
          && (!slot.server.daemonHostId || (targetHadHostId && targetDaemonTime.localeCompare(sourceRow.daemon_last_seen_at) >= 0)),
        );
        return sourceRow
          ? {
            ...slot,
            server: {
              ...slot.server,
              deviceId: targetId,
              daemonHostId: shouldUpdateHostId ? mergedHostId : slot.server.daemonHostId,
            },
          }
          : slot;
      });
      void (
        rewritten > 0 &&
        this.db.prepare('UPDATE cli_slots SET payload_json = ?, updated_at = ? WHERE user_id = ?').run(JSON.stringify(nextSlots), now, userId)
      );
      return rewritten;
    };
    return row ? apply(row.payload_json) : 0;
  }

  public cleanupOfflineDevices(
    userId: string,
    deviceIds: readonly string[],
    isPhysicallyConnected: (deviceId: string, daemonHostId: string) => boolean,
  ): { removedDeviceIds: string[]; absentDeviceIds: string[] } {
    this.requireUserRow(userId);
    assertCondition(
      Array.isArray(deviceIds) && deviceIds.length >= 1 && deviceIds.length <= 100,
      () => new Error('deviceIds must contain between 1 and 100 unique exact IDs'),
    );
    const requestedDeviceIds = Array.from(deviceIds);
    const uniqueValid = requestedDeviceIds.every(
      (id) => typeof id === 'string' && id.length > 0 && id.trim() === id,
    ) && new Set(requestedDeviceIds).size === requestedDeviceIds.length;
    assertCondition(uniqueValid, () => new Error('deviceIds must contain between 1 and 100 unique exact IDs'));

    const placeholders = requestedDeviceIds.map(() => '?').join(', ');
    const rows = this.db
      .prepare(`SELECT * FROM devices WHERE device_id IN (${placeholders})`)
      .all<RawDeviceRow>(...requestedDeviceIds);

    const ownedRowsByDeviceId = new Map<string, Array<{ daemonConnected: boolean; daemonHostId: string; clientConnected: boolean }>>();
    const foreignDeviceIds = new Set<string>();
    rows.forEach((row) => {
      void (row.user_id === userId
        ? ownedRowsByDeviceId.set(row.device_id, [
          ...(ownedRowsByDeviceId.get(row.device_id) ?? []),
          { daemonConnected: row.daemon_connected === 1, daemonHostId: row.daemon_host_id, clientConnected: row.client_connected === 1 },
        ])
        : foreignDeviceIds.add(row.device_id));
    });

    const outcomes = requestedDeviceIds.map((deviceId) => ({
      deviceId,
      outcome: RELAY_OFFLINE_DEVICE_CLEANUP_CHIPS.run(RELAY_OFFLINE_DEVICE_CLEANUP_TABLE, {
        deviceId,
        ownedRows: ownedRowsByDeviceId.get(deviceId) ?? [],
        ownedByForeignAccount: foreignDeviceIds.has(deviceId),
        isPhysicallyConnected,
      }),
    }));
    const rejected = outcomes
      .filter((entry) => entry.outcome.rejectReason !== null)
      .map((entry) => ({ deviceId: entry.deviceId, reason: entry.outcome.rejectReason as 'online' | 'not_owned' | 'not_daemon' }));
    assertCondition(rejected.length === 0, () => new DeviceCleanupRejectedError(rejected));

    const absentDeviceIds = outcomes
      .filter((entry) => entry.outcome.disposition === 'mark-absent')
      .map((entry) => entry.deviceId);
    const removedDeviceIds = outcomes
      .filter((entry) => entry.outcome.disposition === 'remove-offline-daemon')
      .map((entry) => entry.deviceId);

    const deleteRows = (): void => {
      this.withTransaction(() => {
        const deleteStmt = this.db.prepare('DELETE FROM devices WHERE user_id = ? AND device_id = ?');
        const deleteAliasStmt = this.db.prepare('DELETE FROM device_aliases WHERE user_id = ? AND (target_device_id = ? OR alias_device_id = ?)');
        removedDeviceIds.forEach((deviceId) => {
          deleteStmt.run(userId, deviceId);
          deleteAliasStmt.run(userId, deviceId, deviceId);
        });
      });
    };
    void (removedDeviceIds.length > 0 && deleteRows());
    return { removedDeviceIds, absentDeviceIds };
  }

  public getDevice(userId: string, deviceId: string): RelaySqliteDeviceSnapshot | null {
    const canonicalId = this.resolveCanonicalDeviceId(userId, deviceId);
    const row = canonicalId ? this.getDeviceRow(userId, canonicalId) : null;
    return row ? mapDeviceSnapshot(row) : null;
  }

  public listDevices(userId: string): RelaySqliteDeviceSnapshot[] {
    this.requireUserRow(userId);
    const rows = this.db
      .prepare('SELECT * FROM devices WHERE user_id = ? ORDER BY updated_at DESC, device_id ASC')
      .all<RawDeviceRow>(userId);
    return rows.map(mapDeviceSnapshot);
  }

  public getAccountDirectory(userId: string): RelayAccountDirectory {
    const user = this.requireUserRow(userId);
    const rows = this.db
      .prepare('SELECT * FROM devices WHERE user_id = ? ORDER BY updated_at DESC, device_id ASC')
      .all<RawDeviceRow>(user.user_id);
    return {
      schemaVersion: 1,
      user: { id: user.user_id, username: user.username },
      devices: rows.map(mapDirectoryDevice),
      updatedAt: stableNow(),
    };
  }

  public getPublicUser(userId: string): TraversalRelayPublicUser | null {
    const mapping = this.getUserMapping(userId);
    return mapping ? toPublicUser(mapping) : null;
  }

  // --- Machines ---

  private challengeKey(userId: string, requestId: string): string {
    return `${userId}:${requestId}`;
  }

  private pruneExpiredChallenges(map: Map<string, PendingMachineChallenge>, nowMs = Date.now()): void {
    Array.from(map.entries())
      .filter(([, challenge]) => Date.parse(challenge.expiresAt) <= nowMs)
      .forEach(([key]) => map.delete(key));
  }

  private consumeChallenge(
    map: Map<string, PendingMachineChallenge>,
    userId: string,
    requestId: string,
    challengeValue: string,
  ): PendingMachineChallenge {
    return consumeChallengeFromMap(map, this.challengeKey(userId, requestId), challengeValue);
  }

  public upsertSeedMachine(record: TraversalRelayMachineRecord): TraversalRelayMachineSnapshot {
    this.db
      .prepare(`
        INSERT INTO machines (
          machine_id, owner_account_id, device_id, display_name, status, device_token_hash, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(machine_id) DO UPDATE SET
          owner_account_id = excluded.owner_account_id,
          device_id = excluded.device_id,
          display_name = excluded.display_name,
          status = excluded.status,
          device_token_hash = excluded.device_token_hash,
          updated_at = excluded.updated_at
      `)
      .run(
        record.machineId,
        record.ownerAccountId,
        record.deviceId,
        record.displayName,
        record.status,
        record.deviceTokenHash,
        record.createdAt,
        record.updatedAt,
      );
    return toMachineSnapshot(record);
  }

  public createEnrollChallenge(userId: string, deviceId: string) {
    this.requireUserRow(userId);
    const canonicalId = this.resolveCanonicalDeviceId(userId, deviceId);
    assertCondition(Boolean(canonicalId), () => new MachineIdentityError(400, 'invalid_machine_request', 'deviceId is required'));
    return createMachineChallengeEntry(this.enrollChallenges, { userId, deviceId: canonicalId });
  }

  public verifyEnrollChallenge(options: {
    userId: string;
    requestId: string;
    challenge: string;
    deviceToken: string;
    displayName?: string;
  }): TraversalRelayMachineSnapshot {
    this.requireUserRow(options.userId);
    const pending = this.consumeChallenge(this.enrollChallenges, options.userId, options.requestId, options.challenge);
    assertCondition(Boolean(options.deviceToken.trim()), () => new MachineIdentityError(400, 'invalid_machine_request', 'deviceToken is required'));
    const deviceTokenHash = hashDeviceToken(options.deviceToken);
    const now = stableNow();
    return this.withTransaction(() => {
      this.requireUserRow(options.userId);
      const proofRow = this.db
        .prepare('SELECT * FROM machines WHERE device_token_hash = ?')
        .get(deviceTokenHash) as RawMachineRow | undefined;
      const existingByProof = proofRow ? mapMachineRecord(proofRow) : null;
      const deviceRow = this.db
        .prepare('SELECT 1 AS found FROM machines WHERE owner_account_id = ? AND device_id = ? LIMIT 1')
        .get(options.userId, pending.deviceId) as { found: number } | undefined;
      const outcome = RELAY_MACHINE_ENROLL_DECISION_CHIPS.run(RELAY_MACHINE_ENROLL_TABLE, {
        callerUserId: options.userId,
        targetDeviceId: pending.deviceId,
        existingByProof,
        hasExistingAccountDeviceBinding: Boolean(deviceRow),
      });
      assertMachineOutcome(outcome);
      const machine: TraversalRelayMachineRecord = outcome.disposition === 'reuse-existing-machine-idempotent' && existingByProof
        ? existingByProof
        : {
          machineId: `mach_${randomHex(16)}`,
          ownerAccountId: options.userId,
          deviceId: pending.deviceId,
          displayName: options.displayName?.trim() || pending.deviceId,
          status: 'active',
          deviceTokenHash,
          createdAt: now,
          updatedAt: now,
        };
      return outcome.disposition === 'reuse-existing-machine-idempotent' && existingByProof
        ? toMachineSnapshot(existingByProof)
        : this.upsertSeedMachine(machine);
    });
  }

  public createPossessionChallenge(userId: string, machineId: string) {
    this.requireUserRow(userId);
    const row = this.db.prepare('SELECT * FROM machines WHERE machine_id = ?').get(machineId) as RawMachineRow | undefined;
    const machine = row ? mapMachineRecord(row) : null;
    const gateOutcome = RELAY_MACHINE_ACCESS_GATE_CHIPS.run(RELAY_MACHINE_ACCESS_GATE_TABLE, {
      operation: 'create-possession',
      callerUserId: userId,
      machine,
    });
    assertMachineOutcome(gateOutcome);
    this.pruneExpiredChallenges(this.possessionChallenges);
    const requestId = randomHex(16);
    const challenge: PendingMachineChallenge = {
      requestId,
      challenge: randomHex(24),
      userId,
      deviceId: machine!.deviceId,
      machineId: machine!.machineId,
      expiresAt: new Date(Date.now() + MACHINE_CHALLENGE_TTL_MS).toISOString(),
    };
    this.possessionChallenges.set(this.challengeKey(userId, requestId), challenge);
    return { requestId: challenge.requestId, challenge: challenge.challenge, expiresAt: challenge.expiresAt };
  }

  public verifyPossessionChallenge(options: {
    userId: string;
    requestId: string;
    challenge: string;
    deviceToken: string;
  }): TraversalRelayMachineSnapshot {
    this.requireUserRow(options.userId);
    const pending = this.consumeChallenge(this.possessionChallenges, options.userId, options.requestId, options.challenge);
    const row = this.db.prepare('SELECT * FROM machines WHERE machine_id = ?').get(pending.machineId) as RawMachineRow | undefined;
    const machine = row ? mapMachineRecord(row) : null;
    const gateOutcome = RELAY_MACHINE_ACCESS_GATE_CHIPS.run(RELAY_MACHINE_ACCESS_GATE_TABLE, {
      operation: 'verify-possession',
      callerUserId: options.userId,
      machine,
      providedTokenHash: hashDeviceToken(options.deviceToken),
    });
    assertMachineOutcome(gateOutcome);
    return toMachineSnapshot(machine!);
  }

  public revokeMachine(userId: string, machineId: string): TraversalRelayMachineSnapshot {
    this.requireUserRow(userId);
    const now = stableNow();
    return this.withTransaction(() => {
      const row = this.db.prepare('SELECT * FROM machines WHERE machine_id = ?').get(machineId) as RawMachineRow | undefined;
      const machine = row ? mapMachineRecord(row) : null;
      const gateOutcome = RELAY_MACHINE_ACCESS_GATE_CHIPS.run(RELAY_MACHINE_ACCESS_GATE_TABLE, {
        operation: 'revoke',
        callerUserId: userId,
        machine,
      });
      assertMachineOutcome(gateOutcome);
      const alreadyRevoked = gateOutcome.disposition === 'noop-already-revoked';
      void (!alreadyRevoked && this.db.prepare("UPDATE machines SET status = 'revoked', updated_at = ? WHERE machine_id = ?").run(now, machineId));
      return toMachineSnapshot(alreadyRevoked ? machine! : { ...machine!, status: 'revoked', updatedAt: now });
    });
  }

  public listMachines(userId: string): TraversalRelayMachineSnapshot[] {
    this.requireUserRow(userId);
    const rows = this.db
      .prepare('SELECT * FROM machines WHERE owner_account_id = ? ORDER BY updated_at DESC, machine_id ASC')
      .all<RawMachineRow>(userId);
    return rows.map((row) => toMachineSnapshot(mapMachineRecord(row)));
  }

  // --- Audit logs ---

  public appendAuditLog(input: AppendAuditLogInput): RelayAuditLogEntry {
    const createdAt = input.createdAt?.trim() || stableNow();
    const detailJson = JSON.stringify(input.detail ?? {});
    const result = this.db
      .prepare('INSERT INTO audit_logs (actor_user_id, actor_username, action, target_user_id, target_device_id, detail_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(
        input.actorUserId,
        input.actorUsername,
        input.action,
        input.targetUserId ?? '',
        input.targetDeviceId ?? '',
        detailJson,
        createdAt,
      );
    const row = this.db
      .prepare('SELECT * FROM audit_logs WHERE id = ?')
      .get(Number(result.lastInsertRowid)) as RawAuditRow;
    return mapAuditRow(row);
  }

  public listAuditLogs(options: ListAuditLogsOptions = {}): { entries: RelayAuditLogEntry[]; total: number } {
    const limit = Math.max(1, Math.min(500, Math.floor(options.limit ?? 50)));
    const offset = Math.max(0, Math.floor(options.offset ?? 0));
    const targetUserId = options.targetUserId?.trim() ?? '';
    const whereClause = targetUserId ? 'WHERE target_user_id = ?' : '';
    const filterParams = targetUserId ? [targetUserId] : [];
    const totalRow = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM audit_logs ${whereClause}`)
      .get(...filterParams) as { cnt: number };
    const rows = this.db
      .prepare(`SELECT * FROM audit_logs ${whereClause} ORDER BY id DESC LIMIT ? OFFSET ?`)
      .all<RawAuditRow>(...filterParams, limit, offset);
    return {
      entries: rows.map(mapAuditRow),
      total: Number(totalRow.cnt ?? 0),
    };
  }

  // --- Sidecar 1: cli_slots ---

  public readCliSlots(userId: string): CloudSlotState {
    const row = this.db
      .prepare('SELECT payload_json FROM cli_slots WHERE user_id = ?')
      .get(userId) as { payload_json: string } | undefined;
    return row
      ? configuredSlotState(parseSyncedSlots(safeParseJson<unknown>(row.payload_json, [])))
      : { configured: false };
  }

  public replaceAllCliSlots(userId: string, slots: readonly SyncedSlot[]): CloudSlotState {
    const validated = parseSyncedSlots(slots);
    this.db
      .prepare('INSERT INTO cli_slots (user_id, payload_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at')
      .run(userId, JSON.stringify(validated), stableNow());
    return configuredSlotState(validated);
  }

  public replaceCliSlot(userId: string, slot: number, binding: SyncedSlotBinding): CloudSlotState {
    const validatedBinding = parseSyncedSlotBinding(binding);
    const validatedSlot = parseSyncedSlot({ ...validatedBinding, slot });
    return this.withTransaction(() => {
      const current = this.readCliSlots(userId);
      const next = (current.configured ? current.slots : []).filter((entry) => entry.slot !== validatedSlot.slot);
      next.push(validatedSlot);
      next.sort((left, right) => left.slot - right.slot);
      return this.replaceAllCliSlots(userId, next);
    });
  }

  public getCliSlotSchemaVersion(): number {
    return CLI_SLOT_CONFIG_SCHEMA_VERSION;
  }

  // --- Sidecar 2: synced_layouts ---

  public listSyncedLayouts(userId: string): SyncedWindowGroup[] {
    const rows = this.db
      .prepare('SELECT payload_json FROM synced_layouts WHERE user_id = ?')
      .all<{ payload_json: string }>(userId);
    return rows
      .map((row) => parseSyncedWindowGroup(JSON.parse(row.payload_json), 'synced_layouts.payload_json'))
      .sort((left, right) => right.updatedAt - left.updatedAt || left.name.localeCompare(right.name));
  }

  public getSyncedLayout(userId: string, layoutId: string): SyncedWindowGroup {
    const row = requireValue(
      this.db.prepare('SELECT payload_json FROM synced_layouts WHERE user_id = ? AND layout_id = ?').get(userId, layoutId) as { payload_json: string } | undefined,
      () => new SyncedLayoutNotFoundError(layoutId),
    );
    return parseSyncedWindowGroup(JSON.parse(row.payload_json), `synced_layouts.${layoutId}`);
  }

  public upsertRawSyncedLayout(userId: string, layout: SyncedWindowGroup): SyncedWindowGroup {
    const validated = parseSyncedWindowGroup(layout, `synced_layouts.${layout.id}`);
    this.db
      .prepare('INSERT INTO synced_layouts (user_id, layout_id, payload_json, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, layout_id) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at')
      .run(userId, validated.id, JSON.stringify(validated), new Date(validated.updatedAt).toISOString());
    return validated;
  }

  public createSyncedLayout(
    userId: string,
    input: { draft: SyncedWindowGroupDraft; updatedByDeviceId?: string },
  ): SyncedWindowGroup {
    const draft = parseSyncedWindowGroupDraft(input.draft, 'layout');
    return this.withTransaction(() => {
      const existing = this.listSyncedLayouts(userId);
      const nameCollision = existing.find((entry) => normalizeKey(entry.name) === normalizeKey(draft.name));
      assertCondition(
        !nameCollision,
        () => new SyncedLayoutConflictError('name_conflict', `Cloud layout named "${draft.name}" already exists`, nameCollision!),
      );
      assertCondition(
        existing.length < SYNCED_LAYOUT_MAX_CLOUD_COUNT,
        () => new LayoutSyncValidationError('layouts', `cannot store more than ${SYNCED_LAYOUT_MAX_CLOUD_COUNT} cloud layouts per user`),
      );
      const created: SyncedWindowGroup = {
        schemaVersion: SYNCED_LAYOUT_SCHEMA_VERSION,
        id: randomUUID(),
        ...draft,
        version: 1,
        contentHash: computeSyncedLayoutContentHash(draft),
        updatedAt: Date.now(),
        ...(input.updatedByDeviceId?.trim() ? { updatedByDeviceId: input.updatedByDeviceId.trim() } : {}),
      };
      return this.upsertRawSyncedLayout(userId, created);
    });
  }

  public updateSyncedLayout(
    userId: string,
    layoutId: string,
    input: { draft: SyncedWindowGroupDraft; expectedVersion?: number; updatedByDeviceId?: string },
  ): SyncedWindowGroup {
    const draft = parseSyncedWindowGroupDraft(input.draft, 'layout');
    return this.withTransaction(() => {
      const existing = this.listSyncedLayouts(userId);
      const current = requireValue(
        existing.find((entry) => entry.id === layoutId),
        () => new SyncedLayoutNotFoundError(layoutId),
      );
      assertCondition(
        input.expectedVersion === undefined || current.version === input.expectedVersion,
        () => new SyncedLayoutConflictError('version_conflict', `Cloud layout version changed (expected ${input.expectedVersion}, actual ${current.version})`, current),
      );
      const nameCollision = existing.find((entry) => entry.id !== layoutId && normalizeKey(entry.name) === normalizeKey(draft.name));
      assertCondition(
        !nameCollision,
        () => new SyncedLayoutConflictError('name_conflict', `Another cloud layout named "${draft.name}" already exists`, nameCollision!),
      );
      const updated: SyncedWindowGroup = {
        schemaVersion: SYNCED_LAYOUT_SCHEMA_VERSION,
        id: current.id,
        ...draft,
        version: current.version + 1,
        contentHash: computeSyncedLayoutContentHash(draft),
        updatedAt: Math.max(Date.now(), current.updatedAt + 1),
        ...(input.updatedByDeviceId?.trim() ? { updatedByDeviceId: input.updatedByDeviceId.trim() } : {}),
      };
      return this.upsertRawSyncedLayout(userId, updated);
    });
  }

  public deleteSyncedLayout(
    userId: string,
    layoutId: string,
    options?: { expectedVersion?: number },
  ): { deletedId: string } {
    return this.withTransaction(() => {
      const current = this.getSyncedLayout(userId, layoutId);
      assertCondition(
        options?.expectedVersion === undefined || current.version === options.expectedVersion,
        () => new SyncedLayoutConflictError('version_conflict', `Cloud layout version changed (expected ${options?.expectedVersion}, actual ${current.version})`, current),
      );
      this.db.prepare('DELETE FROM synced_layouts WHERE user_id = ? AND layout_id = ?').run(userId, layoutId);
      return { deletedId: layoutId };
    });
  }

  // --- Sidecar 3: file_hub_configs ---

  public readFileHubConfig(userId: string): AccountFileHubConfig {
    return this.readRawFileHubConfig(userId) ?? createDefaultAccountFileHubConfig();
  }

  public readRawFileHubConfig(userId: string): AccountFileHubConfig | null {
    const row = this.db
      .prepare('SELECT payload_json FROM file_hub_configs WHERE user_id = ?')
      .get(userId) as { payload_json: string } | undefined;
    return row ? parseAccountFileHubConfig(JSON.parse(row.payload_json)) : null;
  }

  public writeFileHubConfig(userId: string, rawConfig: unknown): AccountFileHubConfig {
    const next = parseAccountFileHubConfig({
      ...(isRecord(rawConfig) ? rawConfig : {}),
      schemaVersion: FILE_HUB_CONFIG_SCHEMA_VERSION,
      updatedAt: new Date().toISOString(),
    });
    this.db
      .prepare('INSERT INTO file_hub_configs (user_id, payload_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at')
      .run(userId, JSON.stringify(next), next.updatedAt ?? stableNow());
    return next;
  }

  // --- Sidecar 4: network_policies ---

  public readNetworkPolicy(userId: string): GlobalNetworkPriorityPolicy | null {
    const row = this.db
      .prepare('SELECT payload_json FROM network_policies WHERE user_id = ?')
      .get(userId) as { payload_json: string } | undefined;
    const obj = row ? safeParseJson<Record<string, unknown> | null>(row.payload_json, null) : null;
    const updatedByDeviceId = obj ? normalizeOptionalDeviceId(obj.updatedByDeviceId) : undefined;
    return obj
      ? {
        schemaVersion: GLOBAL_NETWORK_POLICY_SCHEMA_VERSION,
        primaryNetwork: normalizePrimaryNetwork(obj.primaryNetwork),
        updatedAtMs: normalizeUpdatedAtMs(obj.updatedAtMs, Date.now()),
        ...(updatedByDeviceId ? { updatedByDeviceId } : {}),
      }
      : null;
  }

  public writeNetworkPolicy(
    userId: string,
    rawInput: unknown,
    nowMs = Date.now(),
  ): NetworkPolicyWriteResult {
    const obj = isRecord(rawInput) ? rawInput : {};
    const primaryNetwork = normalizePrimaryNetwork(obj.primaryNetwork);
    const updatedAtMs = normalizeUpdatedAtMs(obj.updatedAtMs, nowMs);
    const updatedByDeviceId = normalizeOptionalDeviceId(obj.updatedByDeviceId);
    return this.withTransaction(() => {
      const existing = this.readNetworkPolicy(userId);
      const stale = Boolean(existing && updatedAtMs < existing.updatedAtMs);
      const next: GlobalNetworkPriorityPolicy = {
        schemaVersion: GLOBAL_NETWORK_POLICY_SCHEMA_VERSION,
        primaryNetwork,
        updatedAtMs,
        ...(updatedByDeviceId ? { updatedByDeviceId } : {}),
      };
      void (
        !stale &&
        this.db.prepare('INSERT INTO network_policies (user_id, payload_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at')
          .run(userId, JSON.stringify(next), new Date(updatedAtMs).toISOString())
      );
      return stale ? { applied: false, policy: existing! } : { applied: true, policy: next };
    });
  }

  // --- Sidecar 5: quick_phrases ---

  public listQuickPhrases(userId: string): QuickPhraseItem[] {
    const rows = this.db
      .prepare('SELECT payload_json FROM quick_phrases WHERE user_id = ?')
      .all(userId) as unknown as Array<{ payload_json: string }>;
    return rows
      .map((row) => normalizeQuickPhraseItems([safeParseJson<unknown>(row.payload_json, null)]))
      .reduce<QuickPhraseItem[]>((merged, items) => mergeQuickPhrases(merged, items), []);
  }

  public mergeQuickPhrases(userId: string, rawIncoming: unknown): QuickPhraseItem[] {
    const incoming = normalizeQuickPhraseItems(rawIncoming);
    return this.withTransaction(() => {
      const current = this.listQuickPhrases(userId);
      const merged = pruneQuickPhraseTombstones(
        mergeQuickPhrases(current, incoming),
        Date.now(),
        QUICK_PHRASE_TOMBSTONE_RETENTION_MS,
      );
      const mergedIds = new Set(merged.map((phrase) => phrase.phraseId));
      current
        .filter((phrase) => !mergedIds.has(phrase.phraseId))
        .forEach((phrase) => {
          this.db
            .prepare('DELETE FROM quick_phrases WHERE user_id = ? AND phrase_id = ?')
            .run(userId, phrase.phraseId);
        });
      const statement = this.db.prepare(
        'INSERT INTO quick_phrases (user_id, phrase_id, payload_json, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, phrase_id) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at',
      );
      merged.forEach((phrase) => {
        statement.run(
          userId,
          phrase.phraseId,
          JSON.stringify(phrase),
          new Date(phrase.updatedAtMs > 0 ? phrase.updatedAtMs : Date.now()).toISOString(),
        );
      });
      return merged;
    });
  }

  // --- Sidecar 6: remote_window_shortcuts ---

  public readRemoteWindowShortcuts(userId: string): SyncedRemoteWindowShortcutCatalogSnapshot {
    const row = this.db
      .prepare('SELECT payload_json, updated_at, updated_by_device_id FROM remote_window_shortcuts WHERE user_id = ?')
      .get(userId) as { payload_json: string; updated_at: number; updated_by_device_id: string } | undefined;
    if (!row) return { items: [], updatedAt: 0 };
    const updatedByDeviceId = row.updated_by_device_id?.trim() || undefined;
    return {
      items: normalizeSyncedRemoteWindowShortcuts(safeParseJson<unknown>(row.payload_json, [])),
      updatedAt: normalizeRemoteWindowShortcutUpdatedAt(Number(row.updated_at)),
      ...(updatedByDeviceId ? { updatedByDeviceId } : {}),
    };
  }

  public writeRemoteWindowShortcuts(
    userId: string,
    rawIncoming: unknown,
  ): SyncedRemoteWindowShortcutCatalogSnapshot & { readonly applied: boolean } {
    const obj = (typeof rawIncoming === 'object' && rawIncoming !== null && !Array.isArray(rawIncoming))
      ? (rawIncoming as Record<string, unknown>)
      : (() => { throw new Error('invalid remote-window shortcuts payload'); })();
    if (!Array.isArray(obj.items)) {
      throw new Error('items must be an array');
    }
    const items = normalizeSyncedRemoteWindowShortcuts(obj.items);
    const updatedAt = normalizeRemoteWindowShortcutUpdatedAt(obj.updatedAt) || Math.max(1, Date.now());
    const updatedByDeviceId = typeof obj.updatedByDeviceId === 'string' && obj.updatedByDeviceId.trim()
      ? obj.updatedByDeviceId.trim().slice(0, 128)
      : undefined;

    return this.withTransaction(() => {
      const current = this.readRemoteWindowShortcuts(userId);
      if (updatedAt < current.updatedAt) {
        return { applied: false, ...current };
      }
      this.db
        .prepare(
          'INSERT INTO remote_window_shortcuts (user_id, payload_json, updated_at, updated_by_device_id) VALUES (?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at, updated_by_device_id = excluded.updated_by_device_id',
        )
        .run(userId, JSON.stringify(items), updatedAt, updatedByDeviceId ?? '');
      return {
        applied: true,
        items,
        updatedAt,
        ...(updatedByDeviceId ? { updatedByDeviceId } : {}),
      };
    });
  }

  public summary() {
    const count = (table: string): number => {
      const row = this.db.prepare(`SELECT COUNT(*) AS cnt FROM ${table}`).get() as { cnt: number };
      return Number(row.cnt ?? 0);
    };
    return {
      users: count('user_mappings'),
      devices: count('devices'),
      deviceAliases: count('device_aliases'),
      machines: count('machines'),
      auditLogs: count('audit_logs'),
      cliSlots: count('cli_slots'),
      syncedLayouts: count('synced_layouts'),
      fileHubConfigs: count('file_hub_configs'),
      networkPolicies: count('network_policies'),
      quickPhrases: count('quick_phrases'),
      remoteWindowShortcuts: count('remote_window_shortcuts'),
    };
  }
}
