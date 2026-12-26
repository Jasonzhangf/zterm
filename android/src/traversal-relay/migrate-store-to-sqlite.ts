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
import type { GlobalNetworkPriorityPolicy } from './network-policy-store';
import {
  RelaySqliteStore,
  type RelayUserRole,
  type SeedDeviceInput,
} from './sqlite-store';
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
  // Deliberately ignored: passwordSalt / passwordHash are never migrated or archived.
}

interface LegacyTokenEntry {
  userId?: string;
  // Deliberately ignored: token / refreshToken values are never migrated or archived.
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
  if (!existsSync(filePath)) return fallback;
  const raw = readFileSync(filePath, 'utf8');
  if (!raw.trim()) return fallback;
  return JSON.parse(raw) as T;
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
    try { if (existsSync(tempPath)) unlinkSync(tempPath); } catch { /* noop */ }
    throw error;
  }
}

function normalizeKey(value: string): string {
  return value.trim().toLowerCase();
}

function latestIso(left: string, right: string): string {
  return right.localeCompare(left) > 0 ? right : left;
}

function toSeedDevice(userId: string, entry: LegacyDeviceEntry, deviceIdOverride?: string): SeedDeviceInput | null {
  const deviceId = (deviceIdOverride ?? entry.deviceId ?? '').trim();
  if (!deviceId) return null;
  const createdAt = entry.createdAt?.trim() || new Date().toISOString();
  const updatedAt = entry.updatedAt?.trim() || createdAt;
  const lastSeenAt = entry.lastSeenAt?.trim() || updatedAt;
  return {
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
  };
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
    updatedAt: latestIso(target.updatedAt ?? '', source.updatedAt ?? ''),
    lastSeenAt: latestIso(target.lastSeenAt ?? '', source.lastSeenAt ?? ''),
    clientConnected: false,
    clientLastSeenAt: latestIso(target.clientLastSeenAt ?? '', source.clientLastSeenAt ?? ''),
    daemonConnected: false,
    daemonLastSeenAt: latestIso(target.daemonLastSeenAt ?? '', source.daemonLastSeenAt ?? ''),
    daemonHostId: primary.daemonHostId || secondary.daemonHostId || '',
    daemonVersion: primary.daemonVersion || secondary.daemonVersion || '',
    daemonDirectoryPublishedAt: latestIso(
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

function uniqueConflictDeviceId(
  existing: ReadonlyMap<string, SeedDeviceInput>,
  baseDeviceId: string,
  sourceUserId: string,
): string {
  const shortSuffix = sourceUserId.slice(0, 8).replace(/[^a-zA-Z0-9]/g, '') || 'src';
  let candidate = `${baseDeviceId}-merged-${shortSuffix}`;
  let counter = 2;
  while (existing.has(candidate)) {
    candidate = `${baseDeviceId}-merged-${shortSuffix}-${counter}`;
    counter += 1;
  }
  return candidate;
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

  const slotsByUser = new Map<string, SyncedSlot[]>();
  for (const account of rawSlotAccounts) {
    if (account && typeof account.userId === 'string' && Array.isArray(account.slots)) {
      slotsByUser.set(account.userId, account.slots);
    }
  }

  const usersById = new Map<string, { id: string; username: string; createdAt: string }>();
  const userIdByName = new Map<string, string>();
  for (const user of rawUsers) {
    const id = typeof user.id === 'string' ? user.id.trim() : '';
    const username = typeof user.username === 'string' ? normalizeKey(user.username) : '';
    if (!id || !username) continue;
    usersById.set(id, { id, username, createdAt: user.createdAt?.trim() || new Date().toISOString() });
    userIdByName.set(username, id);
  }

  const resolveUserId = (ref: string): string | null => {
    const trimmed = ref.trim();
    if (usersById.has(trimmed)) return trimmed;
    return userIdByName.get(normalizeKey(trimmed)) ?? null;
  };

  // Identify dropped smoke/test accounts.
  const droppedUserIds = new Set<string>();
  const droppedAccounts: DroppedAccountArchiveEntry[] = [];
  for (const user of usersById.values()) {
    if (!dropSet.has(user.username)) continue;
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
  }

  // Build merge map: sourceUserId -> targetUserId.
  const mergeTargetBySourceId = new Map<string, string>();
  for (const [sourceRef, targetRef] of Object.entries(mergeMap)) {
    const sourceId = resolveUserId(sourceRef);
    const targetId = resolveUserId(targetRef);
    if (!sourceId || !targetId || sourceId === targetId) continue;
    if (droppedUserIds.has(sourceId) || droppedUserIds.has(targetId)) continue;
    mergeTargetBySourceId.set(sourceId, targetId);
  }

  // Surviving users (excluding dropped & merged-source accounts).
  const survivingUsers = new Map<string, { userId: string; username: string; email: string; role: RelayUserRole; createdAt: string }>();
  for (const user of usersById.values()) {
    if (droppedUserIds.has(user.id) || mergeTargetBySourceId.has(user.id)) continue;
    const isPrimaryAdmin = user.id === primaryAdminUserId || user.username === primaryAdminUsername;
    survivingUsers.set(user.id, {
      userId: user.id,
      username: user.username,
      email: isPrimaryAdmin ? primaryAdminEmail : (user.username.includes('@') ? user.username : ''),
      role: isPrimaryAdmin ? 'admin' : 'user',
      createdAt: user.createdAt,
    });
  }

  // Collect devices per surviving user, applying safe conflict handling on merges.
  const devicesByUser = new Map<string, Map<string, SeedDeviceInput>>();
  const renamedMap = new Map<string, string>(); // `${sourceUserId}:${origDeviceId}` -> finalDeviceId
  const renamedConflicts: RenamedDeviceConflict[] = [];
  const mergeStats = new Map<string, MergedAccountSummary>();

  const ensureBucket = <K, V>(map: Map<K, Map<string, V>>, key: K): Map<string, V> => {
    let bucket = map.get(key);
    if (!bucket) {
      bucket = new Map<string, V>();
      map.set(key, bucket);
    }
    return bucket;
  };

  for (const [sourceId, targetId] of mergeTargetBySourceId) {
    const sourceUser = usersById.get(sourceId)!;
    const targetUser = usersById.get(targetId)!;
    mergeStats.set(sourceId, {
      sourceUserId: sourceId,
      sourceUsername: sourceUser.username,
      targetUserId: targetId,
      targetUsername: targetUser.username,
      devicesTransferred: 0,
      devicesMerged: 0,
      devicesRenamed: 0,
      machinesTransferred: 0,
    });
  }

  // Pass 1: native devices belonging directly to surviving users.
  for (const entry of rawDevices) {
    const rawUserId = typeof entry.userId === 'string' ? entry.userId.trim() : '';
    if (!survivingUsers.has(rawUserId)) continue;
    const seed = toSeedDevice(rawUserId, entry);
    if (!seed) continue;
    ensureBucket(devicesByUser, rawUserId).set(seed.deviceId, seed);
  }

  // Pass 2: devices from merged source accounts.
  for (const entry of rawDevices) {
    const sourceUserId = typeof entry.userId === 'string' ? entry.userId.trim() : '';
    const targetUserId = mergeTargetBySourceId.get(sourceUserId);
    if (!targetUserId) continue;
    const seed = toSeedDevice(targetUserId, entry);
    if (!seed) continue;
    const bucket = ensureBucket(devicesByUser, targetUserId);
    const stat = mergeStats.get(sourceUserId)!;
    const existing = bucket.get(seed.deviceId);
    if (!existing) {
      bucket.set(seed.deviceId, seed);
      stat.devicesTransferred += 1;
      continue;
    }
    const distinctHostIds = Boolean(
      existing.daemonHostId
      && seed.daemonHostId
      && existing.daemonHostId !== seed.daemonHostId,
    );
    if (distinctHostIds) {
      const renamedId = uniqueConflictDeviceId(bucket, seed.deviceId, sourceUserId);
      bucket.set(renamedId, { ...seed, deviceId: renamedId });
      renamedMap.set(`${sourceUserId}:${seed.deviceId}`, renamedId);
      renamedConflicts.push({
        sourceUserId,
        targetUserId,
        originalDeviceId: seed.deviceId,
        renamedDeviceId: renamedId,
        sourceHostId: seed.daemonHostId ?? '',
        targetHostId: existing.daemonHostId ?? '',
      });
      stat.devicesRenamed += 1;
    } else {
      bucket.set(seed.deviceId, mergeTwoDeviceInputs(existing, seed));
      stat.devicesMerged += 1;
    }
  }

  // Remap machines.
  const machinesToInsert: TraversalRelayMachineRecord[] = [];
  for (const machine of rawMachines) {
    const owner = machine.ownerAccountId?.trim() ?? '';
    if (droppedUserIds.has(owner)) continue;
    const mergedTarget = mergeTargetBySourceId.get(owner);
    const targetOwner = mergedTarget ?? owner;
    if (!survivingUsers.has(targetOwner)) continue;
    const finalDeviceId = renamedMap.get(`${owner}:${machine.deviceId}`) ?? machine.deviceId;
    if (mergedTarget) {
      const stat = mergeStats.get(owner);
      if (stat) stat.machinesTransferred += 1;
    }
    machinesToInsert.push({
      ...machine,
      ownerAccountId: targetOwner,
      deviceId: finalDeviceId,
    });
  }

  // Merge CLI slots (target wins on identical slot number; non-conflicting slots appended).
  const mergedSlotsByUser = new Map<string, SyncedSlot[]>();
  const applySlotsForOwner = (ownerId: string, slots: SyncedSlot[], isSourceMerge: boolean) => {
    const targetId = mergeTargetBySourceId.get(ownerId) ?? ownerId;
    if (!survivingUsers.has(targetId)) return;
    const existing = mergedSlotsByUser.get(targetId) ?? [];
    const occupied = new Set(existing.map((entry) => entry.slot));
    const next = [...existing];
    for (const slot of slots) {
      if (isSourceMerge && occupied.has(slot.slot)) continue;
      const mappedDeviceId = renamedMap.get(`${ownerId}:${slot.server.deviceId}`) ?? slot.server.deviceId;
      const remappedSlot: SyncedSlot = {
        ...slot,
        server: {
          ...slot.server,
          deviceId: mappedDeviceId,
        },
      };
      if (occupied.has(remappedSlot.slot)) {
        const idx = next.findIndex((entry) => entry.slot === remappedSlot.slot);
        next[idx] = remappedSlot;
      } else {
        next.push(remappedSlot);
        occupied.add(remappedSlot.slot);
      }
    }
    next.sort((left, right) => left.slot - right.slot);
    mergedSlotsByUser.set(targetId, next);
  };

  for (const [ownerId, slots] of slotsByUser) {
    if (survivingUsers.has(ownerId)) applySlotsForOwner(ownerId, slots, false);
  }
  for (const [sourceId, slots] of slotsByUser) {
    if (mergeTargetBySourceId.has(sourceId)) applySlotsForOwner(sourceId, slots, true);
  }

  // Merge synced layouts (preserve target names; rename source collisions).
  const mergedLayoutsByUser = new Map<string, SyncedWindowGroup[]>();
  const addLayoutsForOwner = (ownerId: string, list: SyncedWindowGroup[], isSourceMerge: boolean) => {
    const targetId = mergeTargetBySourceId.get(ownerId) ?? ownerId;
    if (!survivingUsers.has(targetId)) return;
    const existing = mergedLayoutsByUser.get(targetId) ?? [];
    const byId = new Set(existing.map((entry) => entry.id));
    const byName = new Set(existing.map((entry) => normalizeKey(entry.name)));
    const next = [...existing];
    for (const layout of list) {
      if (byId.has(layout.id)) continue;
      let candidateName = layout.name;
      if (isSourceMerge && byName.has(normalizeKey(candidateName))) {
        candidateName = `${layout.name} (merged)`;
        let suffix = 2;
        while (byName.has(normalizeKey(candidateName))) {
          candidateName = `${layout.name} (merged ${suffix})`;
          suffix += 1;
        }
      }
      next.push(candidateName === layout.name ? layout : { ...layout, name: candidateName });
      byId.add(layout.id);
      byName.add(normalizeKey(candidateName));
    }
    mergedLayoutsByUser.set(targetId, next);
  };

  for (const [ownerId, bucket] of Object.entries(rawLayouts)) {
    if (survivingUsers.has(ownerId) && Array.isArray(bucket?.layouts)) {
      addLayoutsForOwner(ownerId, bucket.layouts, false);
    }
  }
  for (const [sourceId, bucket] of Object.entries(rawLayouts)) {
    if (mergeTargetBySourceId.has(sourceId) && Array.isArray(bucket?.layouts)) {
      addLayoutsForOwner(sourceId, bucket.layouts, true);
    }
  }

  // Merge file_hub_configs (target wins if present).
  const mergedFileHubsByUser = new Map<string, AccountFileHubConfig>();
  for (const [ownerId, config] of Object.entries(rawFileHubs)) {
    if (survivingUsers.has(ownerId)) mergedFileHubsByUser.set(ownerId, config);
  }
  for (const [sourceId, config] of Object.entries(rawFileHubs)) {
    const targetId = mergeTargetBySourceId.get(sourceId);
    if (targetId && !mergedFileHubsByUser.has(targetId)) mergedFileHubsByUser.set(targetId, config);
  }

  // Merge network_policies (higher updatedAtMs wins; tie-break target wins).
  const mergedNetworkPoliciesByUser = new Map<string, GlobalNetworkPriorityPolicy>();
  for (const [ownerId, policy] of Object.entries(rawNetworkPolicies)) {
    if (survivingUsers.has(ownerId)) mergedNetworkPoliciesByUser.set(ownerId, policy);
  }
  for (const [sourceId, policy] of Object.entries(rawNetworkPolicies)) {
    const targetId = mergeTargetBySourceId.get(sourceId);
    if (!targetId) continue;
    const existing = mergedNetworkPoliciesByUser.get(targetId);
    if (!existing || policy.updatedAtMs > existing.updatedAtMs) {
      mergedNetworkPoliciesByUser.set(targetId, policy);
    }
  }

  const totalDevices = Array.from(devicesByUser.values()).reduce((sum, map) => sum + map.size, 0);
  const totalLayouts = Array.from(mergedLayoutsByUser.values()).reduce((sum, list) => sum + list.length, 0);
  let droppedAccountsPath: string | null = null;
  let sqliteSummary: ReturnType<RelaySqliteStore['summary']> | null = null;

  if (!dryRun) {
    if (options.backupDir) {
      droppedAccountsPath = join(resolve(options.backupDir), 'dropped-accounts.json');
      writeJsonAtomic(droppedAccountsPath, {
        archivedAt: new Date().toISOString(),
        sourceStorePath: storeJsonPath,
        droppedAccounts,
      });
    }

    const store = new RelaySqliteStore(sqlitePath, {
      defaultMaxDevices: options.defaultMaxDevices ?? 5,
      resetPresenceOnOpen: false,
    });
    try {
      store.withTransaction(() => {
        for (const user of survivingUsers.values()) {
          store.upsertUserMapping({
            userId: user.userId,
            username: user.username,
            email: user.email,
            role: user.role,
            createdAt: user.createdAt,
          });
        }
        for (const deviceMap of devicesByUser.values()) {
          for (const device of deviceMap.values()) {
            store.upsertSeedDevice(device);
          }
        }
        for (const machine of machinesToInsert) {
          store.upsertSeedMachine(machine);
        }
        for (const [userId, slots] of mergedSlotsByUser) {
          store.replaceAllCliSlots(userId, slots);
        }
        for (const [userId, layouts] of mergedLayoutsByUser) {
          for (const layout of layouts) {
            store.upsertRawSyncedLayout(userId, layout);
          }
        }
        for (const [userId, config] of mergedFileHubsByUser) {
          store.writeFileHubConfig(userId, config);
        }
        for (const [userId, policy] of mergedNetworkPoliciesByUser) {
          store.writeNetworkPolicy(userId, policy, policy.updatedAtMs);
        }
      });
      sqliteSummary = store.summary();
    } finally {
      store.close();
    }
  }

  return {
    dryRun,
    storeJsonPath,
    sqlitePath,
    droppedAccountsPath,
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
    sqliteSummary,
  };
}

function parseCliArgs(argv: readonly string[]): {
  storeJsonPath: string;
  sqlitePath: string;
  backupDir?: string;
  dryRun: boolean;
} {
  let storeJsonPath = '';
  let sqlitePath = '';
  let backupDir: string | undefined;
  let dryRun = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--store' && argv[i + 1]) {
      storeJsonPath = argv[i + 1];
      i += 1;
    } else if (arg === '--sqlite' && argv[i + 1]) {
      sqlitePath = argv[i + 1];
      i += 1;
    } else if (arg === '--backup-dir' && argv[i + 1]) {
      backupDir = argv[i + 1];
      i += 1;
    } else if (arg === '--dry-run') {
      dryRun = true;
    }
  }
  if (!storeJsonPath || !sqlitePath) {
    throw new Error('Usage: migrate-store-to-sqlite --store <store.json> --sqlite <relay.db> [--backup-dir <dir>] [--dry-run]');
  }
  return { storeJsonPath, sqlitePath, backupDir, dryRun };
}

function isDirectCliInvocation(): boolean {
  if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
    return true;
  }
  const entry = process.argv[1] ? resolve(process.argv[1]) : '';
  return Boolean(entry && typeof import.meta !== 'undefined' && import.meta.url && entry === resolve(fileURLToPath(import.meta.url)));
}

if (isDirectCliInvocation()) {
  const args = parseCliArgs(process.argv.slice(2));
  const summary = migrateLegacyStoreToSqlite(args);
  console.log(JSON.stringify(summary, null, 2));
}
