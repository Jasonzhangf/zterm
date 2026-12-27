import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AccountFileHubConfig } from '@zterm/shared';
import type { SyncedSlot } from '@zterm/shared/connection/cli-slot-config';
import type {
  RelayEndpointCandidate,
  RelayRegisteredApp,
  RelayTmuxSessionSnapshot,
} from '@zterm/shared/relay-directory';
import type { SyncedWindowGroup } from '@zterm/shared/workspace/synced-layout';
import { failWith, normalizeKey } from './casdoor-auth-helpers';
import type { GlobalNetworkPriorityPolicy } from './network-policy-store';
import {
  RelaySqliteStore,
  type RelayUserRole,
  type SeedDeviceInput,
} from './sqlite-store';
import { decideMigrationRecordAction } from './sqlite-store-policy';
import {
  latestTimestamp,
  parseMigrationCliArgs,
  uniqueConflictDeviceId,
  uniqueMergedLayoutName,
} from './sqlite-store-helpers';
import type { TraversalRelayMachineRecord } from './store';

export const DEFAULT_PRIMARY_ADMIN_USER_ID = 'ae7e940de3b8ce64897244ea34215220';
export const DEFAULT_PRIMARY_ADMIN_USERNAME = 'jason';
export const DEFAULT_PRIMARY_ADMIN_EMAIL = '2094423@qq.com';

export const DEFAULT_DROP_USERNAMES = [
  'zterm-relay-smoke',
  'claw-smoke-1777999225',
  'claw-smoke2-1777999253',
  'jason-1777998759',
] as const;

export const DEFAULT_MERGE_ACCOUNT_MAP: Readonly<Record<string, string>> = {
  '2094423@qq.com': 'jason',
};

interface LegacyUserEntry {
  id?: string;
  username?: string;
  createdAt?: string;
}

interface LegacyTokenEntry {
  userId?: string;
}

interface LegacyDeviceEntry {
  userId?: string;
  deviceId?: string;
  deviceName?: string;
  alias?: string;
  note?: string;
  platform?: string;
  appVersion?: string;
  createdAt?: string;
  updatedAt?: string;
  lastSeenAt?: string;
  clientLastSeenAt?: string;
  daemonLastSeenAt?: string;
  daemonHostId?: string;
  daemonVersion?: string;
  daemonDirectoryPublishedAt?: string;
  daemonEndpoints?: RelayEndpointCandidate[];
  daemonSessions?: RelayTmuxSessionSnapshot[];
  daemonApps?: RelayRegisteredApp[];
}

interface LegacyStoreDocument {
  users?: LegacyUserEntry[];
  tokens?: LegacyTokenEntry[];
  devices?: LegacyDeviceEntry[];
  machines?: TraversalRelayMachineRecord[];
}

interface LegacySlotDocument {
  accounts?: Array<{ userId: string; slots: SyncedSlot[] }>;
}

interface LegacyLayoutDocument {
  users?: Record<string, { layouts?: SyncedWindowGroup[] }>;
}

interface LegacyFileHubDocument {
  users?: Record<string, AccountFileHubConfig>;
}

interface LegacyNetworkPolicyDocument {
  users?: Record<string, GlobalNetworkPriorityPolicy>;
}

export interface DroppedAccountArchiveEntry {
  userId: string;
  username: string;
  createdAt: string;
  deviceCount: number;
  machineCount: number;
  tokenCount: number;
  hadCliSlots: boolean;
  layoutCount: number;
  hadFileHubConfig: boolean;
  hadNetworkPolicy: boolean;
}

export interface RenamedDeviceConflict {
  sourceUserId: string;
  targetUserId: string;
  originalDeviceId: string;
  renamedDeviceId: string;
  sourceHostId: string;
  targetHostId: string;
}

export interface MergedAccountSummary {
  sourceUserId: string;
  sourceUsername: string;
  targetUserId: string;
  targetUsername: string;
  devicesTransferred: number;
  devicesMerged: number;
  devicesRenamed: number;
  machinesTransferred: number;
}

export interface MigrateLegacyStoreOptions {
  storeJsonPath: string;
  sqlitePath: string;
  backupDir?: string;
  dryRun?: boolean;
  mergeAccountMap?: Record<string, string>;
  dropUsernames?: readonly string[];
  primaryAdminUsername?: string;
  primaryAdminUserId?: string;
  primaryAdminEmail?: string;
  defaultMaxDevices?: number;
}

export interface MigrateLegacyStoreSummary {
  dryRun: boolean;
  storeJsonPath: string;
  sqlitePath: string;
  droppedAccountsPath: string | null;
  usersMigrated: number;
  usersDropped: number;
  droppedAccounts: DroppedAccountArchiveEntry[];
  mergedAccounts: MergedAccountSummary[];
  renamedConflicts: RenamedDeviceConflict[];
  devicesMigrated: number;
  machinesMigrated: number;
  cliSlotAccountsMigrated: number;
  layoutsMigrated: number;
  fileHubConfigsMigrated: number;
  networkPoliciesMigrated: number;
  sqliteSummary: ReturnType<RelaySqliteStore['summary']> | null;
}

function readJsonOptional<T>(filePath: string, fallback: T): T {
  const raw = existsSync(filePath) ? readFileSync(filePath, 'utf8') : '';
  return raw.trim().length > 0 ? (JSON.parse(raw) as T) : fallback;
}

function writeJsonAtomic(filePath: string, payload: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  const fd = openSync(tempPath, 'wx', 0o600);
  try {
    writeFileSync(fd, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    fsyncSync(fd);
    closeSync(fd);
    renameSync(tempPath, filePath);
  } catch (error) {
    try { closeSync(fd); } catch { /* noop */ }
    try { void (existsSync(tempPath) && unlinkSync(tempPath)); } catch { /* noop */ }
    return failWith(error instanceof Error ? error : new Error(String(error)));
  }
}

function toSeedDevice(userId: string, entry: LegacyDeviceEntry, deviceIdOverride?: string): SeedDeviceInput | null {
  const deviceId = (deviceIdOverride ?? entry.deviceId ?? '').trim();
  const createdAt = entry.createdAt?.trim() || new Date().toISOString();
  const updatedAt = entry.updatedAt?.trim() || createdAt;
  const lastSeenAt = entry.lastSeenAt?.trim() || updatedAt;
  return deviceId
    ? {
      userId,
      deviceId,
      deviceName: (entry.deviceName ?? '').trim(),
      alias: (entry.alias ?? '').trim(),
      note: (entry.note ?? '').trim(),
      platform: (entry.platform ?? '').trim(),
      appVersion: (entry.appVersion ?? '').trim(),
      createdAt,
      updatedAt,
      lastSeenAt,
      clientConnected: false,
      clientLastSeenAt: entry.clientLastSeenAt ?? '',
      daemonConnected: false,
      daemonLastSeenAt: entry.daemonLastSeenAt ?? '',
      daemonHostId: (entry.daemonHostId ?? '').trim(),
      daemonVersion: (entry.daemonVersion ?? '').trim(),
      daemonDirectoryPublishedAt: entry.daemonDirectoryPublishedAt ?? '',
      daemonEndpoints: Array.isArray(entry.daemonEndpoints) ? entry.daemonEndpoints : [],
      daemonSessions: Array.isArray(entry.daemonSessions) ? entry.daemonSessions : [],
      ...(entry.daemonApps !== undefined ? { daemonApps: entry.daemonApps } : {}),
    }
    : null;
}

function mergeTwoDeviceInputs(target: SeedDeviceInput, source: SeedDeviceInput): SeedDeviceInput {
  const sourceFresher = (source.lastSeenAt ?? '').localeCompare(target.lastSeenAt ?? '') > 0;
  const primary = sourceFresher ? source : target;
  const secondary = sourceFresher ? target : source;
  return {
    userId: target.userId,
    deviceId: target.deviceId,
    deviceName: target.deviceName || source.deviceName || '',
    alias: target.alias || source.alias || '',
    note: target.note || source.note || '',
    platform: target.platform || source.platform || '',
    appVersion: primary.appVersion || secondary.appVersion || '',
    createdAt: (source.createdAt ?? '').localeCompare(target.createdAt ?? '') < 0
      ? source.createdAt
      : target.createdAt,
    updatedAt: latestTimestamp(target.updatedAt ?? '', source.updatedAt ?? ''),
    lastSeenAt: latestTimestamp(target.lastSeenAt ?? '', source.lastSeenAt ?? ''),
    clientConnected: false,
    clientLastSeenAt: latestTimestamp(target.clientLastSeenAt ?? '', source.clientLastSeenAt ?? ''),
    daemonConnected: false,
    daemonLastSeenAt: latestTimestamp(target.daemonLastSeenAt ?? '', source.daemonLastSeenAt ?? ''),
    daemonHostId: primary.daemonHostId || secondary.daemonHostId || '',
    daemonVersion: primary.daemonVersion || secondary.daemonVersion || '',
    daemonDirectoryPublishedAt: latestTimestamp(
      target.daemonDirectoryPublishedAt ?? '',
      source.daemonDirectoryPublishedAt ?? '',
    ),
    daemonEndpoints: (primary.daemonEndpoints?.length ?? 0) > 0
      ? primary.daemonEndpoints
      : (secondary.daemonEndpoints ?? []),
    daemonSessions: (primary.daemonSessions?.length ?? 0) > 0
      ? primary.daemonSessions
      : (secondary.daemonSessions ?? []),
    ...(primary.daemonApps !== undefined
      ? { daemonApps: primary.daemonApps }
      : (secondary.daemonApps !== undefined ? { daemonApps: secondary.daemonApps } : {})),
  };
}

function ensureBucket<K, V>(map: Map<K, Map<string, V>>, key: K): Map<string, V> {
  const existing = map.get(key);
  const created = existing ?? new Map<string, V>();
  void (!existing && map.set(key, created));
  return created;
}

export function migrateLegacyStoreToSqlite(
  options: MigrateLegacyStoreOptions,
): MigrateLegacyStoreSummary {
  const dryRun = Boolean(options.dryRun);
  const storeJsonPath = resolve(options.storeJsonPath);
  const sqlitePath = resolve(options.sqlitePath);
  const dataDir = dirname(storeJsonPath);
  const primaryAdminUsername = normalizeKey(options.primaryAdminUsername ?? DEFAULT_PRIMARY_ADMIN_USERNAME);
  const primaryAdminUserId = (options.primaryAdminUserId ?? DEFAULT_PRIMARY_ADMIN_USER_ID).trim();
  const primaryAdminEmail = normalizeKey(options.primaryAdminEmail ?? DEFAULT_PRIMARY_ADMIN_EMAIL);
  const dropSet = new Set((options.dropUsernames ?? DEFAULT_DROP_USERNAMES).map(normalizeKey));
  const mergeMap = options.mergeAccountMap ?? DEFAULT_MERGE_ACCOUNT_MAP;

  const storeDoc = readJsonOptional<LegacyStoreDocument>(storeJsonPath, {});
  const slotsDoc = readJsonOptional<LegacySlotDocument>(join(dataDir, 'cli-slot-config.json'), {});
  const layoutsDoc = readJsonOptional<LegacyLayoutDocument>(join(dataDir, 'synced-layouts.json'), {});
  const fileHubDoc = readJsonOptional<LegacyFileHubDocument>(join(dataDir, 'file-hub-config.json'), {});
  const networkPolicyDoc = readJsonOptional<LegacyNetworkPolicyDocument>(join(dataDir, 'network-policy.json'), {});

  const rawUsers = Array.isArray(storeDoc.users) ? storeDoc.users : [];
  const rawTokens = Array.isArray(storeDoc.tokens) ? storeDoc.tokens : [];
  const rawDevices = Array.isArray(storeDoc.devices) ? storeDoc.devices : [];
  const rawMachines = Array.isArray(storeDoc.machines) ? storeDoc.machines : [];
  const rawSlotAccounts = Array.isArray(slotsDoc.accounts) ? slotsDoc.accounts : [];
  const rawLayouts = layoutsDoc.users ?? {};
  const rawFileHubs = fileHubDoc.users ?? {};
  const rawNetworkPolicies = networkPolicyDoc.users ?? {};

  const slotsByUser = new Map<string, SyncedSlot[]>(
    rawSlotAccounts
      .filter((account) => Boolean(account && typeof account.userId === 'string' && Array.isArray(account.slots)))
      .map((account) => [account.userId, account.slots]),
  );

  const usersById = new Map<string, { id: string; username: string; createdAt: string }>();
  const userIdByName = new Map<string, string>();
  rawUsers
    .map((user) => ({
      id: typeof user.id === 'string' ? user.id.trim() : '',
      username: typeof user.username === 'string' ? normalizeKey(user.username) : '',
      createdAt: user.createdAt?.trim() || new Date().toISOString(),
    }))
    .filter((entry) => Boolean(entry.id && entry.username))
    .forEach((entry) => {
      usersById.set(entry.id, entry);
      userIdByName.set(entry.username, entry.id);
    });

  const resolveUserId = (ref: string): string | null => {
    const trimmed = ref.trim();
    return usersById.has(trimmed) ? trimmed : (userIdByName.get(normalizeKey(trimmed)) ?? null);
  };

  const droppedUserIds = new Set<string>();
  const droppedAccounts: DroppedAccountArchiveEntry[] = [];
  Array.from(usersById.values())
    .filter((user) => dropSet.has(user.username))
    .forEach((user) => {
      droppedUserIds.add(user.id);
      droppedAccounts.push({
        userId: user.id,
        username: user.username,
        createdAt: user.createdAt,
        deviceCount: rawDevices.filter((d) => d.userId === user.id).length,
        machineCount: rawMachines.filter((m) => m.ownerAccountId === user.id).length,
        tokenCount: rawTokens.filter((t) => t.userId === user.id).length,
        hadCliSlots: slotsByUser.has(user.id),
        layoutCount: Array.isArray(rawLayouts[user.id]?.layouts) ? rawLayouts[user.id].layouts!.length : 0,
        hadFileHubConfig: Boolean(rawFileHubs[user.id]),
        hadNetworkPolicy: Boolean(rawNetworkPolicies[user.id]),
      });
    });

  const mergeTargetBySourceId = new Map<string, string>();
  Object.entries(mergeMap).forEach(([sourceRef, targetRef]) => {
    const sourceId = resolveUserId(sourceRef);
    const targetId = resolveUserId(targetRef);
    const valid = Boolean(
      sourceId
      && targetId
      && sourceId !== targetId
      && !droppedUserIds.has(sourceId)
      && !droppedUserIds.has(targetId),
    );
    void (valid && mergeTargetBySourceId.set(sourceId!, targetId!));
  });

  const survivingUsers = new Map<string, { userId: string; username: string; email: string; role: RelayUserRole; createdAt: string }>();
  Array.from(usersById.values())
    .filter((user) => decideMigrationRecordAction({
      isDropped: droppedUserIds.has(user.id),
      isMergeSource: mergeTargetBySourceId.has(user.id),
      isSurviving: true,
    }) === 'KEEP')
    .forEach((user) => {
      const isPrimaryAdmin = user.id === primaryAdminUserId || user.username === primaryAdminUsername;
      survivingUsers.set(user.id, {
        userId: user.id,
        username: user.username,
        email: isPrimaryAdmin ? primaryAdminEmail : (user.username.includes('@') ? user.username : ''),
        role: isPrimaryAdmin ? 'admin' : 'user',
        createdAt: user.createdAt,
      });
    });

  const devicesByUser = new Map<string, Map<string, SeedDeviceInput>>();
  const renamedMap = new Map<string, string>();
  const renamedConflicts: RenamedDeviceConflict[] = [];
  const mergeStats = new Map<string, MergedAccountSummary>();

  Array.from(mergeTargetBySourceId.entries()).forEach(([sourceId, targetId]) => {
    mergeStats.set(sourceId, {
      sourceUserId: sourceId,
      sourceUsername: usersById.get(sourceId)!.username,
      targetUserId: targetId,
      targetUsername: usersById.get(targetId)!.username,
      devicesTransferred: 0,
      devicesMerged: 0,
      devicesRenamed: 0,
      machinesTransferred: 0,
    });
  });

  // Pass 1: native devices belonging directly to surviving users.
  rawDevices.forEach((entry) => {
    const rawUserId = typeof entry.userId === 'string' ? entry.userId.trim() : '';
    const seed = survivingUsers.has(rawUserId) ? toSeedDevice(rawUserId, entry) : null;
    void (seed && ensureBucket(devicesByUser, rawUserId).set(seed.deviceId, seed));
  });

  // Pass 2: devices from merged source accounts.
  rawDevices.forEach((entry) => {
    const sourceUserId = typeof entry.userId === 'string' ? entry.userId.trim() : '';
    const targetUserId = mergeTargetBySourceId.get(sourceUserId);
    const seed = targetUserId ? toSeedDevice(targetUserId, entry) : null;
    const apply = (targetId: string, device: SeedDeviceInput): void => {
      const bucket = ensureBucket(devicesByUser, targetId);
      const stat = mergeStats.get(sourceUserId)!;
      const existing = bucket.get(device.deviceId);
      const distinctHostIds = Boolean(
        existing && existing.daemonHostId && device.daemonHostId && existing.daemonHostId !== device.daemonHostId,
      );
      const transfer = (): void => {
        bucket.set(device.deviceId, device);
        stat.devicesTransferred += 1;
      };
      const rename = (): void => {
        const renamedId = uniqueConflictDeviceId(bucket, device.deviceId, sourceUserId);
        bucket.set(renamedId, { ...device, deviceId: renamedId });
        renamedMap.set(`${sourceUserId}:${device.deviceId}`, renamedId);
        renamedConflicts.push({
          sourceUserId,
          targetUserId: targetId,
          originalDeviceId: device.deviceId,
          renamedDeviceId: renamedId,
          sourceHostId: device.daemonHostId ?? '',
          targetHostId: existing?.daemonHostId ?? '',
        });
        stat.devicesRenamed += 1;
      };
      const merge = (): void => {
        bucket.set(device.deviceId, mergeTwoDeviceInputs(existing!, device));
        stat.devicesMerged += 1;
      };
      const runner = !existing ? transfer : (distinctHostIds ? rename : merge);
      runner();
    };
    void (targetUserId && seed && apply(targetUserId, seed));
  });

  // Remap machines.
  const machinesToInsert = rawMachines
    .map((machine) => {
      const owner = machine.ownerAccountId?.trim() ?? '';
      const mergedTarget = mergeTargetBySourceId.get(owner);
      const targetOwner = mergedTarget ?? owner;
      const disposition = decideMigrationRecordAction({
        isDropped: droppedUserIds.has(owner),
        isMergeSource: Boolean(mergedTarget),
        isSurviving: survivingUsers.has(targetOwner),
      });
      const include = disposition === 'KEEP' || (disposition === 'MERGE_SOURCE' && survivingUsers.has(targetOwner));
      const stat = mergedTarget ? mergeStats.get(owner) : undefined;
      void (include && stat && (stat.machinesTransferred += 1));
      return include
        ? {
          ...machine,
          ownerAccountId: targetOwner,
          deviceId: renamedMap.get(`${owner}:${machine.deviceId}`) ?? machine.deviceId,
        }
        : null;
    })
    .filter((entry): entry is TraversalRelayMachineRecord => entry !== null);

  // Merge CLI slots.
  const mergedSlotsByUser = new Map<string, SyncedSlot[]>();
  const applySlotsForOwner = (ownerId: string, slots: SyncedSlot[], isSourceMerge: boolean): void => {
    const targetId = mergeTargetBySourceId.get(ownerId) ?? ownerId;
    const execute = (): void => {
      const existing = mergedSlotsByUser.get(targetId) ?? [];
      const slotMap = new Map<number, SyncedSlot>(existing.map((entry) => [entry.slot, entry]));
      slots.forEach((slot) => {
        const skip = isSourceMerge && slotMap.has(slot.slot);
        const mappedDeviceId = renamedMap.get(`${ownerId}:${slot.server.deviceId}`) ?? slot.server.deviceId;
        void (!skip && slotMap.set(slot.slot, { ...slot, server: { ...slot.server, deviceId: mappedDeviceId } }));
      });
      mergedSlotsByUser.set(targetId, Array.from(slotMap.values()).sort((left, right) => left.slot - right.slot));
    };
    void (survivingUsers.has(targetId) && execute());
  };

  Array.from(slotsByUser.entries())
    .filter(([ownerId]) => survivingUsers.has(ownerId))
    .forEach(([ownerId, slots]) => applySlotsForOwner(ownerId, slots, false));
  Array.from(slotsByUser.entries())
    .filter(([sourceId]) => mergeTargetBySourceId.has(sourceId))
    .forEach(([sourceId, slots]) => applySlotsForOwner(sourceId, slots, true));

  // Merge synced layouts.
  const mergedLayoutsByUser = new Map<string, SyncedWindowGroup[]>();
  const addLayoutsForOwner = (ownerId: string, list: SyncedWindowGroup[], isSourceMerge: boolean): void => {
    const targetId = mergeTargetBySourceId.get(ownerId) ?? ownerId;
    const execute = (): void => {
      const existing = mergedLayoutsByUser.get(targetId) ?? [];
      const byId = new Set(existing.map((entry) => entry.id));
      const byName = new Set(existing.map((entry) => normalizeKey(entry.name)));
      const next = [...existing];
      list.forEach((layout) => {
        const add = (): void => {
          const collide = isSourceMerge && byName.has(normalizeKey(layout.name));
          const candidateName = collide ? uniqueMergedLayoutName(byName, layout.name) : layout.name;
          next.push(candidateName === layout.name ? layout : { ...layout, name: candidateName });
          byId.add(layout.id);
          byName.add(normalizeKey(candidateName));
        };
        void (!byId.has(layout.id) && add());
      });
      mergedLayoutsByUser.set(targetId, next);
    };
    void (survivingUsers.has(targetId) && execute());
  };

  Object.entries(rawLayouts)
    .filter(([ownerId, bucket]) => survivingUsers.has(ownerId) && Array.isArray(bucket?.layouts))
    .forEach(([ownerId, bucket]) => addLayoutsForOwner(ownerId, bucket.layouts!, false));
  Object.entries(rawLayouts)
    .filter(([sourceId, bucket]) => mergeTargetBySourceId.has(sourceId) && Array.isArray(bucket?.layouts))
    .forEach(([sourceId, bucket]) => addLayoutsForOwner(sourceId, bucket.layouts!, true));

  // Merge file_hub_configs.
  const mergedFileHubsByUser = new Map<string, AccountFileHubConfig>();
  Object.entries(rawFileHubs)
    .filter(([ownerId]) => survivingUsers.has(ownerId))
    .forEach(([ownerId, config]) => mergedFileHubsByUser.set(ownerId, config));
  Object.entries(rawFileHubs).forEach(([sourceId, config]) => {
    const targetId = mergeTargetBySourceId.get(sourceId);
    void (targetId && !mergedFileHubsByUser.has(targetId) && mergedFileHubsByUser.set(targetId, config));
  });

  // Merge network_policies.
  const mergedNetworkPoliciesByUser = new Map<string, GlobalNetworkPriorityPolicy>();
  Object.entries(rawNetworkPolicies)
    .filter(([ownerId]) => survivingUsers.has(ownerId))
    .forEach(([ownerId, policy]) => mergedNetworkPoliciesByUser.set(ownerId, policy));
  Object.entries(rawNetworkPolicies).forEach(([sourceId, policy]) => {
    const targetId = mergeTargetBySourceId.get(sourceId);
    const existing = targetId ? mergedNetworkPoliciesByUser.get(targetId) : undefined;
    const shouldWrite = Boolean(targetId && (!existing || policy.updatedAtMs > existing.updatedAtMs));
    void (shouldWrite && mergedNetworkPoliciesByUser.set(targetId!, policy));
  });

  const totalDevices = Array.from(devicesByUser.values()).reduce((sum, map) => sum + map.size, 0);
  const totalLayouts = Array.from(mergedLayoutsByUser.values()).reduce((sum, list) => sum + list.length, 0);

  const persist = (): { droppedAccountsPath: string | null; sqliteSummary: ReturnType<RelaySqliteStore['summary']> } => {
    const droppedAccountsPath = options.backupDir
      ? join(resolve(options.backupDir), 'dropped-accounts.json')
      : null;
    void (droppedAccountsPath && writeJsonAtomic(droppedAccountsPath, {
      archivedAt: new Date().toISOString(),
      sourceStorePath: storeJsonPath,
      droppedAccounts,
    }));

    const store = new RelaySqliteStore(sqlitePath, {
      defaultMaxDevices: options.defaultMaxDevices ?? 5,
      resetPresenceOnOpen: false,
    });
    try {
      store.withTransaction(() => {
        Array.from(survivingUsers.values()).forEach((user) => {
          store.upsertUserMapping({
            userId: user.userId,
            username: user.username,
            email: user.email,
            role: user.role,
            createdAt: user.createdAt,
          });
        });
        Array.from(devicesByUser.values()).forEach((deviceMap) => {
          Array.from(deviceMap.values()).forEach((device) => store.upsertSeedDevice(device));
        });
        machinesToInsert.forEach((machine) => store.upsertSeedMachine(machine));
        Array.from(mergedSlotsByUser.entries()).forEach(([userId, slots]) => store.replaceAllCliSlots(userId, slots));
        Array.from(mergedLayoutsByUser.entries()).forEach(([userId, layouts]) => {
          layouts.forEach((layout) => store.upsertRawSyncedLayout(userId, layout));
        });
        Array.from(mergedFileHubsByUser.entries()).forEach(([userId, config]) => store.writeFileHubConfig(userId, config));
        Array.from(mergedNetworkPoliciesByUser.entries()).forEach(([userId, policy]) => store.writeNetworkPolicy(userId, policy, policy.updatedAtMs));
      });
      return { droppedAccountsPath, sqliteSummary: store.summary() };
    } finally {
      store.close();
    }
  };

  const persisted = dryRun ? { droppedAccountsPath: null, sqliteSummary: null } : persist();

  return {
    dryRun,
    storeJsonPath,
    sqlitePath,
    droppedAccountsPath: persisted.droppedAccountsPath,
    usersMigrated: survivingUsers.size,
    usersDropped: droppedAccounts.length,
    droppedAccounts,
    mergedAccounts: Array.from(mergeStats.values()),
    renamedConflicts,
    devicesMigrated: totalDevices,
    machinesMigrated: machinesToInsert.length,
    cliSlotAccountsMigrated: mergedSlotsByUser.size,
    layoutsMigrated: totalLayouts,
    fileHubConfigsMigrated: mergedFileHubsByUser.size,
    networkPoliciesMigrated: mergedNetworkPoliciesByUser.size,
    sqliteSummary: persisted.sqliteSummary,
  };
}

function isDirectCliInvocation(): boolean {
  const cjsMain = typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module;
  const entry = process.argv[1] ? resolve(process.argv[1]) : '';
  const esmMain = Boolean(entry && typeof import.meta !== 'undefined' && import.meta.url && entry === resolve(fileURLToPath(import.meta.url)));
  return cjsMain || esmMain;
}

const runCli = (): void => {
  const args = parseMigrationCliArgs(process.argv.slice(2));
  const summary = migrateLegacyStoreToSqlite(args);
  console.log(JSON.stringify(summary, null, 2));
};
void (isDirectCliInvocation() && runCli());
