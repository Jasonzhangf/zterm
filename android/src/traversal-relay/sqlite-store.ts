import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

interface SqliteStatementSync {
  run(...params: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint };
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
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
  if (!builtin || typeof (builtin as SqliteModule).DatabaseSync !== 'function') {
    throw new Error('node:sqlite DatabaseSync is unavailable; Node.js >= 22.5 is required');
  }
  return builtin as SqliteModule;
}
import {
  FILE_HUB_CONFIG_SCHEMA_VERSION,
  createDefaultAccountFileHubConfig,
  parseAccountFileHubConfig,
  type AccountFileHubConfig,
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
  SyncedLayoutConflictError,
  SyncedLayoutNotFoundError,
} from './layout-sync-store';
import {
  GLOBAL_NETWORK_POLICY_SCHEMA_VERSION,
  type GlobalNetworkPriorityPolicy,
  type GlobalPrimaryNetwork,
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

export {
  DeviceCleanupRejectedError,
  MachineIdentityError,
  SyncedLayoutConflictError,
  SyncedLayoutNotFoundError,
};

export type RelayUserRole = 'admin' | 'user';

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

export interface DeviceQuotaStatus {
  used: number;
  limit: number | null;
  unlimited: boolean;
  remaining: number | null;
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

function normalizeUsername(value: string): string {
  return value.trim().toLowerCase();
}

function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

function normalizeDeviceId(value: string): string {
  return value.trim();
}

function normalizeRole(value: string | undefined): RelayUserRole {
  return value === 'admin' ? 'admin' : 'user';
}

function normalizeMaxDevices(value: number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  if (!Number.isInteger(value) || value < 0) {
    throw new Error('maxDevices must be a non-negative integer or null');
  }
  return value;
}

function hashDeviceToken(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function safeParseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function parseJsonArray<T>(raw: string | null | undefined): T[] {
  const parsed = safeParseJson<unknown>(raw, []);
  return Array.isArray(parsed) ? (parsed as T[]) : [];
}

function latestTimestamp(left: string, right: string): string {
  return right.localeCompare(left) > 0 ? right : left;
}

function hasNonEmptyJsonArray(raw: string | null | undefined): boolean {
  return parseJsonArray<unknown>(raw).length > 0;
}

function normalizePrimaryNetwork(value: unknown): GlobalPrimaryNetwork {
  const normalized = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (normalized === 'lan' || normalized === 'wan') return normalized;
  throw new Error('primaryNetwork must be "lan" or "wan"');
}

function normalizeUpdatedAtMs(value: unknown, fallbackNowMs: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : Math.max(1, Math.floor(fallbackNowMs));
}

function normalizeOptionalDeviceId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, 128) : undefined;
}

function normalizeLayoutNameKey(name: string): string {
  return name.trim().toLocaleLowerCase();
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
    detail: detail && typeof detail === 'object' && !Array.isArray(detail)
      ? (detail as Record<string, unknown>)
      : {},
    createdAt: row.created_at,
  };
}

function computeQuotaStatus(
  role: RelayUserRole,
  maxDevices: number | null,
  used: number,
  defaultMaxDevices: number,
): DeviceQuotaStatus {
  if (role === 'admin') {
    return { used, limit: null, unlimited: true, remaining: null };
  }
  const limit = maxDevices ?? defaultMaxDevices;
  return {
    used,
    limit,
    unlimited: false,
    remaining: Math.max(0, limit - used),
  };
}

function assertMachineOutcome(outcome: {
  readonly errorStatus: number | null;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
}): void {
  if (outcome.errorStatus !== null && outcome.errorCode && outcome.errorMessage) {
    throw new MachineIdentityError(outcome.errorStatus, outcome.errorCode, outcome.errorMessage);
  }
}

function cloneSlot(slot: SyncedSlot): SyncedSlot {
  const copy: SyncedSlot = {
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
  };
  if (slot.alias !== undefined) copy.alias = slot.alias;
  return copy;
}

function configuredSlotState(slots: readonly SyncedSlot[]): CloudSlotState {
  return { configured: true, slots: slots.map(cloneSlot) };
}

function ensureParentDir(dbPath: string): void {
  if (dbPath === ':memory:') return;
  mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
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
    if (options.resetPresenceOnOpen !== false) {
      this.db.exec('UPDATE devices SET client_connected = 0, daemon_connected = 0 WHERE client_connected != 0 OR daemon_connected != 0');
    }
  }

  public close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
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
        if (isOuter) {
          this.db.exec('ROLLBACK');
        } else {
          this.db.exec(`ROLLBACK TO SAVEPOINT ${savepoint}`);
          this.db.exec(`RELEASE SAVEPOINT ${savepoint}`);
        }
      } catch {
        // Keep the original transaction failure.
      }
      throw error;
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
    const row = this.getUserRow(userId);
    if (!row) throw new Error(`user ${userId} not found`);
    return row;
  }

  private getDeviceRow(userId: string, deviceId: string): RawDeviceRow | null {
    const row = this.db
      .prepare('SELECT * FROM devices WHERE user_id = ? AND device_id = ?')
      .get(userId, deviceId) as RawDeviceRow | undefined;
    return row ?? null;
  }

  private ensureDeviceSlotWithinQuota(user: RawUserRow, deviceId: string, now: string): RawDeviceRow {
    const existing = this.getDeviceRow(user.user_id, deviceId);
    if (existing) return existing;
    const role = normalizeRole(user.role);
    const used = this.countDevicesForUser(user.user_id);
    const quota = computeQuotaStatus(role, user.max_devices ?? null, used, this.defaultMaxDevices);
    if (!quota.unlimited && quota.limit !== null && used >= quota.limit) {
      throw new DeviceQuotaExceededError(used, quota.limit);
    }
    this.db
      .prepare(`
        INSERT INTO devices (
          user_id, device_id, created_at, updated_at, last_seen_at
        ) VALUES (?, ?, ?, ?, ?)
      `)
      .run(user.user_id, deviceId, now, now, now);
    return this.getDeviceRow(user.user_id, deviceId)!;
  }

  private applyIdentityPatch(
    userId: string,
    deviceId: string,
    input: { deviceName?: string; platform?: string; appVersion?: string },
  ): void {
    const deviceName = typeof input.deviceName === 'string' ? input.deviceName.trim() : '';
    const platform = typeof input.platform === 'string' ? input.platform.trim() : '';
    const appVersion = typeof input.appVersion === 'string' ? input.appVersion.trim() : '';
    if (deviceName) {
      this.db.prepare('UPDATE devices SET device_name = ? WHERE user_id = ? AND device_id = ?').run(deviceName, userId, deviceId);
    }
    if (platform) {
      this.db.prepare('UPDATE devices SET platform = ? WHERE user_id = ? AND device_id = ?').run(platform, userId, deviceId);
    }
    if (appVersion) {
      this.db.prepare('UPDATE devices SET app_version = ? WHERE user_id = ? AND device_id = ?').run(appVersion, userId, deviceId);
    }
  }

  // --- User mappings & quotas ---

  public upsertUserMapping(input: UpsertUserMappingInput): RelayUserMapping {
    const userId = input.userId.trim();
    const username = normalizeUsername(input.username);
    if (!userId) throw new Error('userId is required');
    if (!username) throw new Error('username is required');
    const existing = this.getUserRow(userId);
    const now = input.updatedAt?.trim() || stableNow();
    const createdAt = existing?.created_at ?? input.createdAt?.trim() ?? now;
    const casdoorSub = input.casdoorSub === undefined
      ? (existing?.casdoor_sub ?? null)
      : (input.casdoorSub?.trim() || null);
    const email = input.email === undefined
      ? (existing?.email ?? '')
      : normalizeEmail(input.email);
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
    if (!normalized) return null;
    const row = this.db
      .prepare('SELECT * FROM user_mappings WHERE casdoor_sub = ?')
      .get(normalized) as RawUserRow | undefined;
    return row ? mapUserRow(row) : null;
  }

  public getUserMappingByUsername(username: string): RelayUserMapping | null {
    const normalized = normalizeUsername(username);
    if (!normalized) return null;
    const row = this.db
      .prepare('SELECT * FROM user_mappings WHERE LOWER(username) = ? ORDER BY updated_at DESC LIMIT 1')
      .get(normalized) as RawUserRow | undefined;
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
      .all() as unknown as RawAdminUserRow[];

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
    const conditions: string[] = [];
    const params: string[] = [];
    if (filter.userId?.trim()) {
      conditions.push('d.user_id = ?');
      params.push(filter.userId.trim());
    }
    if (filter.search?.trim()) {
      const like = `%${filter.search.trim().toLowerCase()}%`;
      conditions.push(
        '(LOWER(d.device_id) LIKE ? OR LOWER(d.device_name) LIKE ? OR LOWER(d.alias) LIKE ? OR LOWER(d.note) LIKE ? OR LOWER(u.username) LIKE ?)',
      );
      params.push(like, like, like, like, like);
    }
    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = this.db
      .prepare(`
        SELECT d.*, u.username, u.email
        FROM devices d
        LEFT JOIN user_mappings u ON u.user_id = d.user_id
        ${whereClause}
        ORDER BY d.updated_at DESC, d.device_id ASC
      `)
      .all(...params) as unknown as RawAdminDeviceRow[];

    return rows.map((row) => ({
      ...mapDeviceSnapshot(row),
      userId: row.user_id,
      username: row.username ?? '',
      email: row.email ?? '',
    }));
  }

  // --- Device aliases ---

  public resolveCanonicalDeviceId(userId: string, rawDeviceId: string): string {
    const trimmed = normalizeDeviceId(rawDeviceId);
    if (!trimmed) return '';
    const row = this.db
      .prepare('SELECT target_device_id FROM device_aliases WHERE user_id = ? AND alias_device_id = ?')
      .get(userId, trimmed) as { target_device_id: string } | undefined;
    return row ? row.target_device_id : trimmed;
  }

  public listDeviceAliases(userId: string): RelayDeviceAliasRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM device_aliases WHERE user_id = ? ORDER BY created_at DESC, alias_device_id ASC')
      .all(userId) as unknown as RawAliasRow[];
    return rows.map(mapAliasRow);
  }

  // --- Devices & directory ---

  public upsertSeedDevice(input: SeedDeviceInput): RelaySqliteDeviceSnapshot {
    const deviceId = normalizeDeviceId(input.deviceId);
    if (!deviceId) throw new Error('deviceId is required');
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

  public setClientConnected(options: {
    userId: string;
    deviceId: string;
    deviceName?: string;
    platform?: string;
    appVersion?: string;
    connected: boolean;
  }): RelaySqliteDeviceSnapshot {
    const rawDeviceId = normalizeDeviceId(options.deviceId);
    if (!rawDeviceId) throw new Error('deviceId is required');
    const now = stableNow();
    return this.withTransaction(() => {
      const user = this.requireUserRow(options.userId);
      const canonicalId = this.resolveCanonicalDeviceId(user.user_id, rawDeviceId);
      this.ensureDeviceSlotWithinQuota(user, canonicalId, now);
      this.applyIdentityPatch(user.user_id, canonicalId, options);
      this.db
        .prepare(`
          UPDATE devices
          SET client_connected = ?, client_last_seen_at = ?, updated_at = ?, last_seen_at = ?
          WHERE user_id = ? AND device_id = ?
        `)
        .run(options.connected ? 1 : 0, now, now, now, user.user_id, canonicalId);
      return mapDeviceSnapshot(this.getDeviceRow(user.user_id, canonicalId)!);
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
    const rawDeviceId = normalizeDeviceId(options.deviceId);
    const hostId = options.hostId.trim();
    if (!rawDeviceId) throw new Error('deviceId is required');
    if (!hostId) throw new Error('hostId is required');
    const now = stableNow();
    const publishedAt = options.publishedAt?.trim() || now;
    return this.withTransaction(() => {
      const user = this.requireUserRow(options.userId);
      const canonicalId = this.resolveCanonicalDeviceId(user.user_id, rawDeviceId);
      const existing = this.ensureDeviceSlotWithinQuota(user, canonicalId, now);
      this.applyIdentityPatch(user.user_id, canonicalId, options);
      const daemonVersion = typeof options.daemonVersion === 'string' && options.daemonVersion.trim()
        ? options.daemonVersion.trim()
        : existing.daemon_version;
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
        .run(hostId, daemonVersion, now, publishedAt, endpointsJson, sessionsJson, appsJson, now, now, user.user_id, canonicalId);
      return mapDirectoryDevice(this.getDeviceRow(user.user_id, canonicalId)!);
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
    const rawDeviceId = normalizeDeviceId(options.deviceId);
    const hostId = options.hostId.trim();
    if (!rawDeviceId) throw new Error('deviceId is required');
    if (!hostId) throw new Error('hostId is required');
    const now = stableNow();
    return this.withTransaction(() => {
      const user = this.requireUserRow(options.userId);
      const canonicalId = this.resolveCanonicalDeviceId(user.user_id, rawDeviceId);
      const existing = this.ensureDeviceSlotWithinQuota(user, canonicalId, now);
      this.applyIdentityPatch(user.user_id, canonicalId, options);
      const daemonVersion = typeof options.daemonVersion === 'string' && options.daemonVersion.trim()
        ? options.daemonVersion.trim()
        : existing.daemon_version;
      this.db
        .prepare(`
          UPDATE devices
          SET daemon_connected = ?,
              daemon_host_id = ?,
              daemon_version = ?,
              daemon_last_seen_at = ?,
              updated_at = ?,
              last_seen_at = ?
          WHERE user_id = ? AND device_id = ?
        `)
        .run(options.connected ? 1 : 0, hostId, daemonVersion, now, now, now, user.user_id, canonicalId);
      return mapDeviceSnapshot(this.getDeviceRow(user.user_id, canonicalId)!);
    });
  }

  public clearOtherDaemonHostBindings(options: {
    userId: string;
    deviceId: string;
    hostId: string;
  }): boolean {
    const rawDeviceId = normalizeDeviceId(options.deviceId);
    const hostId = options.hostId.trim();
    this.requireUserRow(options.userId);
    if (!rawDeviceId || !hostId) return false;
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
  }

  public updateDeviceMeta(options: {
    userId: string;
    deviceId: string;
    deviceName?: string;
    alias?: string;
    note?: string;
  }): RelaySqliteDeviceSnapshot {
    const rawDeviceId = normalizeDeviceId(options.deviceId);
    if (!rawDeviceId) throw new RelayDeviceNotFoundError(options.deviceId);
    const now = stableNow();
    return this.withTransaction(() => {
      this.requireUserRow(options.userId);
      const canonicalId = this.resolveCanonicalDeviceId(options.userId, rawDeviceId);
      const existing = this.getDeviceRow(options.userId, canonicalId);
      if (!existing) throw new RelayDeviceNotFoundError(rawDeviceId);
      const deviceName = options.deviceName === undefined ? existing.device_name : options.deviceName.trim();
      const alias = options.alias === undefined ? existing.alias : options.alias.trim();
      const note = options.note === undefined ? existing.note : options.note.trim();
      this.db
        .prepare(`
          UPDATE devices
          SET device_name = ?, alias = ?, note = ?, updated_at = ?
          WHERE user_id = ? AND device_id = ?
        `)
        .run(deviceName, alias, note, now, options.userId, canonicalId);
      return mapDeviceSnapshot(this.getDeviceRow(options.userId, canonicalId)!);
    });
  }

  public deleteDevice(options: {
    userId: string;
    deviceId: string;
  }): DeleteDeviceResult {
    const rawDeviceId = normalizeDeviceId(options.deviceId);
    if (!rawDeviceId) throw new RelayDeviceNotFoundError(options.deviceId);
    return this.withTransaction(() => {
      this.requireUserRow(options.userId);
      const canonicalId = this.resolveCanonicalDeviceId(options.userId, rawDeviceId);
      const existing = this.getDeviceRow(options.userId, canonicalId);
      if (!existing) throw new RelayDeviceNotFoundError(rawDeviceId);

      const aliases = this.db
        .prepare('SELECT alias_device_id FROM device_aliases WHERE user_id = ? AND target_device_id = ?')
        .all(options.userId, canonicalId) as unknown as Array<{ alias_device_id: string }>;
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
    if (!row) return 0;
    const slots = parseJsonArray<SyncedSlot>(row.payload_json);
    const kept = slots.filter((slot) => !deviceIds.has(slot.server.deviceId));
    const detached = slots.length - kept.length;
    if (detached > 0) {
      this.db
        .prepare('UPDATE cli_slots SET payload_json = ?, updated_at = ? WHERE user_id = ?')
        .run(JSON.stringify(kept), stableNow(), userId);
    }
    return detached;
  }

  public mergeDevices(options: {
    userId: string;
    targetDeviceId: string;
    sourceDeviceIds: readonly string[];
  }): MergeDevicesResult {
    const targetId = normalizeDeviceId(options.targetDeviceId);
    if (!targetId) throw new RelayDeviceMergeError('targetDeviceId is required');
    const uniqueSources = Array.from(
      new Set(options.sourceDeviceIds.map(normalizeDeviceId).filter(Boolean)),
    );
    if (uniqueSources.length === 0) {
      throw new RelayDeviceMergeError('sourceDeviceIds must contain at least one deviceId');
    }
    if (uniqueSources.includes(targetId)) {
      throw new RelayDeviceMergeError('sourceDeviceIds must not include targetDeviceId');
    }

    const now = stableNow();
    return this.withTransaction(() => {
      this.requireUserRow(options.userId);
      const targetRow = this.getDeviceRow(options.userId, targetId);
      if (!targetRow) throw new RelayDeviceNotFoundError(targetId);

      const sourceRows: RawDeviceRow[] = uniqueSources.map((sourceId) => {
        const row = this.getDeviceRow(options.userId, sourceId);
        if (!row) throw new RelayDeviceNotFoundError(sourceId);
        return row;
      });

      const sortedSources = [...sourceRows].sort(
        (left, right) =>
          right.last_seen_at.localeCompare(left.last_seen_at)
          || right.daemon_last_seen_at.localeCompare(left.daemon_last_seen_at),
      );

      let daemonHostId = targetRow.daemon_host_id;
      let daemonVersion = targetRow.daemon_version;
      let daemonPublishedAt = targetRow.daemon_directory_published_at;
      let daemonEndpointsJson = targetRow.daemon_endpoints_json;
      let daemonSessionsJson = targetRow.daemon_sessions_json;
      let daemonAppsJson = targetRow.daemon_apps_json;
      let deviceName = targetRow.device_name;
      let platform = targetRow.platform;
      let appVersion = targetRow.app_version;
      let lastSeenAt = targetRow.last_seen_at;
      let clientLastSeenAt = targetRow.client_last_seen_at;
      let daemonLastSeenAt = targetRow.daemon_last_seen_at;
      let clientConnected = targetRow.client_connected;
      let daemonConnected = targetRow.daemon_connected;
      const targetHadHostId = Boolean(daemonHostId);
      const targetDaemonTime = targetRow.daemon_last_seen_at;

      for (const src of sortedSources) {
        if (!deviceName && src.device_name) deviceName = src.device_name;
        if (!platform && src.platform) platform = src.platform;
        if (!appVersion && src.app_version) appVersion = src.app_version;
        if (!daemonHostId && src.daemon_host_id) daemonHostId = src.daemon_host_id;
        if (!daemonVersion && src.daemon_version) daemonVersion = src.daemon_version;
        if (!daemonPublishedAt && src.daemon_directory_published_at) daemonPublishedAt = src.daemon_directory_published_at;
        if (!hasNonEmptyJsonArray(daemonEndpointsJson) && hasNonEmptyJsonArray(src.daemon_endpoints_json)) {
          daemonEndpointsJson = src.daemon_endpoints_json;
        }
        if (!hasNonEmptyJsonArray(daemonSessionsJson) && hasNonEmptyJsonArray(src.daemon_sessions_json)) {
          daemonSessionsJson = src.daemon_sessions_json;
        }
        if (daemonAppsJson === null && src.daemon_apps_json !== null) daemonAppsJson = src.daemon_apps_json;
        lastSeenAt = latestTimestamp(lastSeenAt, src.last_seen_at);
        clientLastSeenAt = latestTimestamp(clientLastSeenAt, src.client_last_seen_at);
        daemonLastSeenAt = latestTimestamp(daemonLastSeenAt, src.daemon_last_seen_at);
        clientConnected = Math.max(clientConnected, src.client_connected);
        daemonConnected = Math.max(daemonConnected, src.daemon_connected);
      }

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
          deviceName,
          platform,
          appVersion,
          now,
          lastSeenAt,
          clientConnected,
          clientLastSeenAt,
          daemonConnected,
          daemonLastSeenAt,
          daemonHostId,
          daemonVersion,
          daemonPublishedAt,
          daemonEndpointsJson,
          daemonSessionsJson,
          daemonAppsJson,
          options.userId,
          targetId,
        );

      const absorbedHostIds: string[] = [];
      const seenAbsorbed = new Set<string>();
      const sourceById = new Map<string, RawDeviceRow>(sourceRows.map((row) => [row.device_id, row]));

      for (const src of sourceRows) {
        if (src.daemon_host_id && !seenAbsorbed.has(src.daemon_host_id)) {
          seenAbsorbed.add(src.daemon_host_id);
          absorbedHostIds.push(src.daemon_host_id);
        }
        // Flatten any existing chained aliases (old -> source becomes old -> target).
        this.db
          .prepare('UPDATE device_aliases SET target_device_id = ? WHERE user_id = ? AND target_device_id = ?')
          .run(targetId, options.userId, src.device_id);
        // Remove any degenerate self-alias.
        this.db
          .prepare('DELETE FROM device_aliases WHERE user_id = ? AND alias_device_id = ?')
          .run(options.userId, targetId);
        // Insert direct 1-hop alias source -> target.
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
        // Rewrite machine bindings to target device.
        this.db
          .prepare('UPDATE machines SET device_id = ?, updated_at = ? WHERE owner_account_id = ? AND device_id = ?')
          .run(targetId, now, options.userId, src.device_id);
        // Delete source device row.
        this.db
          .prepare('DELETE FROM devices WHERE user_id = ? AND device_id = ?')
          .run(options.userId, src.device_id);
      }

      const rewrittenSlotCount = this.rewriteSlotsForMerge(
        options.userId,
        targetId,
        daemonHostId,
        targetHadHostId,
        targetDaemonTime,
        sourceById,
        now,
      );

      return {
        targetDevice: mapDeviceSnapshot(this.getDeviceRow(options.userId, targetId)!),
        mergedSourceIds: uniqueSources,
        absorbedHostIds,
        rewrittenSlotCount,
      };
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
    if (!row) return 0;
    const slots = parseJsonArray<SyncedSlot>(row.payload_json);
    let rewritten = 0;
    const nextSlots = slots.map((slot) => {
      const sourceRow = sourceById.get(slot.server.deviceId);
      if (!sourceRow) return slot;
      rewritten += 1;
      const shouldUpdateHostId = Boolean(
        mergedHostId
        && (
          !slot.server.daemonHostId
          || (targetHadHostId && targetDaemonTime.localeCompare(sourceRow.daemon_last_seen_at) >= 0)
        ),
      );
      return {
        ...slot,
        server: {
          ...slot.server,
          deviceId: targetId,
          daemonHostId: shouldUpdateHostId ? mergedHostId : slot.server.daemonHostId,
        },
      };
    });
    if (rewritten > 0) {
      this.db
        .prepare('UPDATE cli_slots SET payload_json = ?, updated_at = ? WHERE user_id = ?')
        .run(JSON.stringify(nextSlots), now, userId);
    }
    return rewritten;
  }

  public cleanupOfflineDevices(
    userId: string,
    deviceIds: readonly string[],
    isPhysicallyConnected: (deviceId: string, daemonHostId: string) => boolean,
  ): { removedDeviceIds: string[]; absentDeviceIds: string[] } {
    this.requireUserRow(userId);
    if (!Array.isArray(deviceIds) || deviceIds.length < 1 || deviceIds.length > 100) {
      throw new Error('deviceIds must contain between 1 and 100 unique exact IDs');
    }
    const requestedDeviceIds = Array.from(deviceIds);
    const requested = new Set<string>();
    for (const deviceId of requestedDeviceIds) {
      if (typeof deviceId !== 'string' || deviceId.length === 0 || deviceId.trim() !== deviceId || requested.has(deviceId)) {
        throw new Error('deviceIds must contain between 1 and 100 unique exact IDs');
      }
      requested.add(deviceId);
    }
    const placeholders = requestedDeviceIds.map(() => '?').join(', ');
    const rows = this.db
      .prepare(`SELECT * FROM devices WHERE device_id IN (${placeholders})`)
      .all(...requestedDeviceIds) as unknown as RawDeviceRow[];

    const ownedRowsByDeviceId = new Map<string, Array<{ daemonConnected: boolean; daemonHostId: string; clientConnected: boolean }>>();
    const foreignDeviceIds = new Set<string>();
    for (const row of rows) {
      if (row.user_id === userId) {
        const list = ownedRowsByDeviceId.get(row.device_id) ?? [];
        list.push({
          daemonConnected: row.daemon_connected === 1,
          daemonHostId: row.daemon_host_id,
          clientConnected: row.client_connected === 1,
        });
        ownedRowsByDeviceId.set(row.device_id, list);
      } else {
        foreignDeviceIds.add(row.device_id);
      }
    }

    const removedDeviceIds: string[] = [];
    const absentDeviceIds: string[] = [];
    const rejected: Array<{ deviceId: string; reason: 'online' | 'not_owned' | 'not_daemon' }> = [];
    for (const deviceId of requestedDeviceIds) {
      const outcome = RELAY_OFFLINE_DEVICE_CLEANUP_CHIPS.run(RELAY_OFFLINE_DEVICE_CLEANUP_TABLE, {
        deviceId,
        ownedRows: ownedRowsByDeviceId.get(deviceId) ?? [],
        ownedByForeignAccount: foreignDeviceIds.has(deviceId),
        isPhysicallyConnected,
      });
      if (outcome.rejectReason !== null) rejected.push({ deviceId, reason: outcome.rejectReason });
      else if (outcome.disposition === 'mark-absent') absentDeviceIds.push(deviceId);
      else if (outcome.disposition === 'remove-offline-daemon') removedDeviceIds.push(deviceId);
    }
    if (rejected.length > 0) throw new DeviceCleanupRejectedError(rejected);
    if (removedDeviceIds.length === 0) return { removedDeviceIds: [], absentDeviceIds };

    this.withTransaction(() => {
      const deleteStmt = this.db.prepare('DELETE FROM devices WHERE user_id = ? AND device_id = ?');
      const deleteAliasStmt = this.db.prepare('DELETE FROM device_aliases WHERE user_id = ? AND (target_device_id = ? OR alias_device_id = ?)');
      for (const deviceId of removedDeviceIds) {
        deleteStmt.run(userId, deviceId);
        deleteAliasStmt.run(userId, deviceId, deviceId);
      }
    });
    return { removedDeviceIds, absentDeviceIds };
  }

  public getDevice(userId: string, deviceId: string): RelaySqliteDeviceSnapshot | null {
    const canonicalId = this.resolveCanonicalDeviceId(userId, deviceId);
    if (!canonicalId) return null;
    const row = this.getDeviceRow(userId, canonicalId);
    return row ? mapDeviceSnapshot(row) : null;
  }

  public listDevices(userId: string): RelaySqliteDeviceSnapshot[] {
    this.requireUserRow(userId);
    const rows = this.db
      .prepare('SELECT * FROM devices WHERE user_id = ? ORDER BY updated_at DESC, device_id ASC')
      .all(userId) as unknown as RawDeviceRow[];
    return rows.map(mapDeviceSnapshot);
  }

  public getAccountDirectory(userId: string): RelayAccountDirectory {
    const user = this.requireUserRow(userId);
    const rows = this.db
      .prepare('SELECT * FROM devices WHERE user_id = ? ORDER BY updated_at DESC, device_id ASC')
      .all(user.user_id) as unknown as RawDeviceRow[];
    return {
      schemaVersion: 1,
      user: {
        id: user.user_id,
        username: user.username,
      },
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
    for (const [key, challenge] of map) {
      if (Date.parse(challenge.expiresAt) <= nowMs) map.delete(key);
    }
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
    if (!canonicalId) throw new MachineIdentityError(400, 'invalid_machine_request', 'deviceId is required');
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
    if (!options.deviceToken.trim()) {
      throw new MachineIdentityError(400, 'invalid_machine_request', 'deviceToken is required');
    }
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
      if (outcome.disposition === 'reuse-existing-machine-idempotent' && existingByProof) {
        return toMachineSnapshot(existingByProof);
      }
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
      this.upsertSeedMachine(machine);
      return toMachineSnapshot(machine);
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
      if (gateOutcome.disposition === 'noop-already-revoked') return toMachineSnapshot(machine!);
      this.db
        .prepare("UPDATE machines SET status = 'revoked', updated_at = ? WHERE machine_id = ?")
        .run(now, machineId);
      return toMachineSnapshot({ ...machine!, status: 'revoked', updatedAt: now });
    });
  }

  public listMachines(userId: string): TraversalRelayMachineSnapshot[] {
    this.requireUserRow(userId);
    const rows = this.db
      .prepare('SELECT * FROM machines WHERE owner_account_id = ? ORDER BY updated_at DESC, machine_id ASC')
      .all(userId) as unknown as RawMachineRow[];
    return rows.map((row) => toMachineSnapshot(mapMachineRecord(row)));
  }

  // --- Audit logs ---

  public appendAuditLog(input: AppendAuditLogInput): RelayAuditLogEntry {
    const createdAt = input.createdAt?.trim() || stableNow();
    const detailJson = JSON.stringify(input.detail ?? {});
    const result = this.db
      .prepare(`
        INSERT INTO audit_logs (
          actor_user_id, actor_username, action, target_user_id, target_device_id, detail_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `)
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
      .all(...filterParams, limit, offset) as unknown as RawAuditRow[];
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
    if (!row) return { configured: false };
    return configuredSlotState(parseSyncedSlots(safeParseJson<unknown>(row.payload_json, [])));
  }

  public replaceAllCliSlots(userId: string, slots: readonly SyncedSlot[]): CloudSlotState {
    const validated = parseSyncedSlots(slots);
    this.db
      .prepare(`
        INSERT INTO cli_slots (user_id, payload_json, updated_at)
        VALUES (?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET
          payload_json = excluded.payload_json,
          updated_at = excluded.updated_at
      `)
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
      .all(userId) as unknown as Array<{ payload_json: string }>;
    return rows
      .map((row) => parseSyncedWindowGroup(JSON.parse(row.payload_json), 'synced_layouts.payload_json'))
      .sort((left, right) => right.updatedAt - left.updatedAt || left.name.localeCompare(right.name));
  }

  public getSyncedLayout(userId: string, layoutId: string): SyncedWindowGroup {
    const row = this.db
      .prepare('SELECT payload_json FROM synced_layouts WHERE user_id = ? AND layout_id = ?')
      .get(userId, layoutId) as { payload_json: string } | undefined;
    if (!row) throw new SyncedLayoutNotFoundError(layoutId);
    return parseSyncedWindowGroup(JSON.parse(row.payload_json), `synced_layouts.${layoutId}`);
  }

  public upsertRawSyncedLayout(userId: string, layout: SyncedWindowGroup): SyncedWindowGroup {
    const validated = parseSyncedWindowGroup(layout, `synced_layouts.${layout.id}`);
    this.db
      .prepare(`
        INSERT INTO synced_layouts (user_id, layout_id, payload_json, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(user_id, layout_id) DO UPDATE SET
          payload_json = excluded.payload_json,
          updated_at = excluded.updated_at
      `)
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
      const nameCollision = existing.find(
        (entry) => normalizeLayoutNameKey(entry.name) === normalizeLayoutNameKey(draft.name),
      );
      if (nameCollision) {
        throw new SyncedLayoutConflictError(
          'name_conflict',
          `Cloud layout named "${draft.name}" already exists`,
          nameCollision,
        );
      }
      if (existing.length >= SYNCED_LAYOUT_MAX_CLOUD_COUNT) {
        throw new LayoutSyncValidationError(
          'layouts',
          `cannot store more than ${SYNCED_LAYOUT_MAX_CLOUD_COUNT} cloud layouts per user`,
        );
      }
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
      const current = existing.find((entry) => entry.id === layoutId);
      if (!current) throw new SyncedLayoutNotFoundError(layoutId);
      if (input.expectedVersion !== undefined && current.version !== input.expectedVersion) {
        throw new SyncedLayoutConflictError(
          'version_conflict',
          `Cloud layout version changed (expected ${input.expectedVersion}, actual ${current.version})`,
          current,
        );
      }
      const nameCollision = existing.find(
        (entry) =>
          entry.id !== layoutId
          && normalizeLayoutNameKey(entry.name) === normalizeLayoutNameKey(draft.name),
      );
      if (nameCollision) {
        throw new SyncedLayoutConflictError(
          'name_conflict',
          `Another cloud layout named "${draft.name}" already exists`,
          nameCollision,
        );
      }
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
      if (options?.expectedVersion !== undefined && current.version !== options.expectedVersion) {
        throw new SyncedLayoutConflictError(
          'version_conflict',
          `Cloud layout version changed (expected ${options.expectedVersion}, actual ${current.version})`,
          current,
        );
      }
      this.db.prepare('DELETE FROM synced_layouts WHERE user_id = ? AND layout_id = ?').run(userId, layoutId);
      return { deletedId: layoutId };
    });
  }

  // --- Sidecar 3: file_hub_configs ---

  public readFileHubConfig(userId: string): AccountFileHubConfig {
    const row = this.db
      .prepare('SELECT payload_json FROM file_hub_configs WHERE user_id = ?')
      .get(userId) as { payload_json: string } | undefined;
    if (!row) return createDefaultAccountFileHubConfig();
    return parseAccountFileHubConfig(JSON.parse(row.payload_json));
  }

  public readRawFileHubConfig(userId: string): AccountFileHubConfig | null {
    const row = this.db
      .prepare('SELECT payload_json FROM file_hub_configs WHERE user_id = ?')
      .get(userId) as { payload_json: string } | undefined;
    return row ? parseAccountFileHubConfig(JSON.parse(row.payload_json)) : null;
  }

  public writeFileHubConfig(userId: string, rawConfig: unknown): AccountFileHubConfig {
    const next = parseAccountFileHubConfig({
      ...(rawConfig && typeof rawConfig === 'object' ? (rawConfig as Record<string, unknown>) : {}),
      schemaVersion: FILE_HUB_CONFIG_SCHEMA_VERSION,
      updatedAt: new Date().toISOString(),
    });
    this.db
      .prepare(`
        INSERT INTO file_hub_configs (user_id, payload_json, updated_at)
        VALUES (?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET
          payload_json = excluded.payload_json,
          updated_at = excluded.updated_at
      `)
      .run(userId, JSON.stringify(next), next.updatedAt ?? stableNow());
    return next;
  }

  // --- Sidecar 4: network_policies ---

  public readNetworkPolicy(userId: string): GlobalNetworkPriorityPolicy | null {
    const row = this.db
      .prepare('SELECT payload_json FROM network_policies WHERE user_id = ?')
      .get(userId) as { payload_json: string } | undefined;
    if (!row) return null;
    const obj = safeParseJson<Record<string, unknown> | null>(row.payload_json, null);
    if (!obj) return null;
    return {
      schemaVersion: GLOBAL_NETWORK_POLICY_SCHEMA_VERSION,
      primaryNetwork: normalizePrimaryNetwork(obj.primaryNetwork),
      updatedAtMs: normalizeUpdatedAtMs(obj.updatedAtMs, Date.now()),
      ...(normalizeOptionalDeviceId(obj.updatedByDeviceId)
        ? { updatedByDeviceId: normalizeOptionalDeviceId(obj.updatedByDeviceId) }
        : {}),
    };
  }

  public writeNetworkPolicy(
    userId: string,
    rawInput: unknown,
    nowMs = Date.now(),
  ): NetworkPolicyWriteResult {
    const obj = typeof rawInput === 'object' && rawInput !== null && !Array.isArray(rawInput)
      ? (rawInput as Record<string, unknown>)
      : {};
    const primaryNetwork = normalizePrimaryNetwork(obj.primaryNetwork);
    const updatedAtMs = normalizeUpdatedAtMs(obj.updatedAtMs, nowMs);
    const updatedByDeviceId = normalizeOptionalDeviceId(obj.updatedByDeviceId);
    return this.withTransaction(() => {
      const existing = this.readNetworkPolicy(userId);
      if (existing && updatedAtMs < existing.updatedAtMs) {
        return { applied: false, policy: existing };
      }
      const next: GlobalNetworkPriorityPolicy = {
        schemaVersion: GLOBAL_NETWORK_POLICY_SCHEMA_VERSION,
        primaryNetwork,
        updatedAtMs,
        ...(updatedByDeviceId ? { updatedByDeviceId } : {}),
      };
      this.db
        .prepare(`
          INSERT INTO network_policies (user_id, payload_json, updated_at)
          VALUES (?, ?, ?)
          ON CONFLICT(user_id) DO UPDATE SET
            payload_json = excluded.payload_json,
            updated_at = excluded.updated_at
        `)
        .run(userId, JSON.stringify(next), new Date(updatedAtMs).toISOString());
      return { applied: true, policy: next };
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
    };
  }
}
