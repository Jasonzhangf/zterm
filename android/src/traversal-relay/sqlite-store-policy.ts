// @policy-table
import { decideWorkspaceOrdered } from '@zterm/shared/workspace/workspace-policy-wasm';

export type RelayUserRole = 'admin' | 'user';
export type GlobalPrimaryNetwork = 'lan' | 'wan';

export interface DeviceQuotaStatus {
  used: number;
  limit: number | null;
  unlimited: boolean;
  remaining: number | null;
}

// ---------------------------------------------------------------------------
// 1. Device Quota Admission
// ---------------------------------------------------------------------------

export type SqliteDeviceQuotaAction = 'ALLOW_EXISTING' | 'REJECT_DISABLED' | 'REJECT_QUOTA_EXCEEDED' | 'ALLOW_INSERT';

export interface SqliteDeviceQuotaFacts {
  hasExistingDevice: boolean;
  accountDisabled: boolean;
  unlimited: boolean;
  used: number;
  limit: number | null;
}

export interface SqliteDeviceQuotaRule {
  hasExistingDevice?: boolean;
  accountDisabled?: boolean;
  unlimited?: boolean;
  quotaExceeded?: boolean;
  action: SqliteDeviceQuotaAction;
}

export const SQLITE_DEVICE_QUOTA_RULES: readonly SqliteDeviceQuotaRule[] = [
  { hasExistingDevice: true, action: 'ALLOW_EXISTING' },
  { accountDisabled: true, action: 'REJECT_DISABLED' },
  { unlimited: false, quotaExceeded: true, action: 'REJECT_QUOTA_EXCEEDED' },
  { action: 'ALLOW_INSERT' },
];

export function decideDeviceQuotaAdmission(
  facts: SqliteDeviceQuotaFacts,
  rules: readonly SqliteDeviceQuotaRule[] = SQLITE_DEVICE_QUOTA_RULES,
): SqliteDeviceQuotaAction {
  const quotaExceeded = !facts.unlimited && facts.limit !== null && facts.used >= facts.limit;
  return decideWorkspaceOrdered(rules, {
    hasExistingDevice: facts.hasExistingDevice,
    accountDisabled: facts.accountDisabled,
    unlimited: facts.unlimited,
    quotaExceeded,
  })?.action ?? 'REJECT_QUOTA_EXCEEDED';
}

// ---------------------------------------------------------------------------
// 2. Device Merge Plan
// ---------------------------------------------------------------------------

export type SqliteDeviceMergeAction =
  | 'REJECT_MISSING_TARGET'
  | 'REJECT_EMPTY_SOURCES'
  | 'REJECT_SELF_MERGE'
  | 'REJECT_TARGET_NOT_FOUND'
  | 'REJECT_SOURCE_NOT_FOUND'
  | 'REJECT_CROSS_ACCOUNT'
  | 'MERGE';

export interface SqliteDeviceMergeFacts {
  hasTargetId: boolean;
  hasSources: boolean;
  includesSelf: boolean;
  targetExists: boolean;
  allSourcesExist: boolean;
  crossAccountMismatch: boolean;
}

export interface SqliteDeviceMergeRule {
  hasTargetId?: boolean;
  hasSources?: boolean;
  includesSelf?: boolean;
  targetExists?: boolean;
  allSourcesExist?: boolean;
  crossAccountMismatch?: boolean;
  action: SqliteDeviceMergeAction;
}

export const SQLITE_DEVICE_MERGE_RULES: readonly SqliteDeviceMergeRule[] = [
  { hasTargetId: false, action: 'REJECT_MISSING_TARGET' },
  { hasSources: false, action: 'REJECT_EMPTY_SOURCES' },
  { includesSelf: true, action: 'REJECT_SELF_MERGE' },
  { targetExists: false, action: 'REJECT_TARGET_NOT_FOUND' },
  { allSourcesExist: false, action: 'REJECT_SOURCE_NOT_FOUND' },
  { crossAccountMismatch: true, action: 'REJECT_CROSS_ACCOUNT' },
  { action: 'MERGE' },
];

export function decideDeviceMergePlan(
  facts: SqliteDeviceMergeFacts,
  rules: readonly SqliteDeviceMergeRule[] = SQLITE_DEVICE_MERGE_RULES,
): SqliteDeviceMergeAction {
  return decideWorkspaceOrdered(rules, { ...facts })?.action ?? 'REJECT_MISSING_TARGET';
}

// ---------------------------------------------------------------------------
// 3. Device Mutation Admission (patch / delete)
// ---------------------------------------------------------------------------

export type SqliteDeviceMutationAction = 'REJECT_EMPTY_ID' | 'REJECT_NOT_FOUND' | 'REJECT_WRONG_OWNER' | 'ALLOW';

export interface SqliteDeviceMutationFacts {
  hasDeviceId: boolean;
  deviceExists: boolean;
  ownerMatches: boolean;
}

export interface SqliteDeviceMutationRule {
  hasDeviceId?: boolean;
  deviceExists?: boolean;
  ownerMatches?: boolean;
  action: SqliteDeviceMutationAction;
}

export const SQLITE_DEVICE_MUTATION_RULES: readonly SqliteDeviceMutationRule[] = [
  { hasDeviceId: false, action: 'REJECT_EMPTY_ID' },
  { deviceExists: false, action: 'REJECT_NOT_FOUND' },
  { ownerMatches: false, action: 'REJECT_WRONG_OWNER' },
  { action: 'ALLOW' },
];

export function decideDeviceMutationAdmission(
  facts: SqliteDeviceMutationFacts,
  rules: readonly SqliteDeviceMutationRule[] = SQLITE_DEVICE_MUTATION_RULES,
): SqliteDeviceMutationAction {
  return decideWorkspaceOrdered(rules, { ...facts })?.action ?? 'REJECT_NOT_FOUND';
}

// ---------------------------------------------------------------------------
// 4. Casdoor User Sync Action
// ---------------------------------------------------------------------------

export type SqliteCasdoorUserSyncAction = 'UPDATE_BY_SUB' | 'MIGRATE_BY_USERNAME' | 'CREATE_NEW';

export interface SqliteCasdoorUserSyncFacts {
  hasByCasdoorSub: boolean;
  hasByUsername: boolean;
}

export interface SqliteCasdoorUserSyncRule {
  hasByCasdoorSub?: boolean;
  hasByUsername?: boolean;
  action: SqliteCasdoorUserSyncAction;
}

export const SQLITE_CASDOOR_USER_SYNC_RULES: readonly SqliteCasdoorUserSyncRule[] = [
  { hasByCasdoorSub: true, action: 'UPDATE_BY_SUB' },
  { hasByUsername: true, action: 'MIGRATE_BY_USERNAME' },
  { action: 'CREATE_NEW' },
];

export function decideCasdoorUserSyncAction(
  facts: SqliteCasdoorUserSyncFacts,
  rules: readonly SqliteCasdoorUserSyncRule[] = SQLITE_CASDOOR_USER_SYNC_RULES,
): SqliteCasdoorUserSyncAction {
  return decideWorkspaceOrdered(rules, { ...facts })?.action ?? 'CREATE_NEW';
}

// ---------------------------------------------------------------------------
// 5. Migration CLI Flag Table & Parser
// ---------------------------------------------------------------------------

export interface MigrationCliFlagSpec {
  flag: string;
  field: 'storeJsonPath' | 'sqlitePath' | 'backupDir' | 'dryRun';
  takesValue: boolean;
}

export const SQLITE_MIGRATION_CLI_FLAG_TABLE: readonly MigrationCliFlagSpec[] = [
  { flag: '--store', field: 'storeJsonPath', takesValue: true },
  { flag: '--sqlite', field: 'sqlitePath', takesValue: true },
  { flag: '--backup-dir', field: 'backupDir', takesValue: true },
  { flag: '--dry-run', field: 'dryRun', takesValue: false },
];

export interface ParsedMigrationCliArgs {
  storeJsonPath: string;
  sqlitePath: string;
  backupDir?: string;
  dryRun: boolean;
}

// ---------------------------------------------------------------------------
// 6. Migration Record Disposition Rules
// ---------------------------------------------------------------------------

export type SqliteMigrationRecordAction = 'DROP' | 'MERGE_SOURCE' | 'KEEP' | 'SKIP';

export interface SqliteMigrationRecordFacts {
  isDropped: boolean;
  isMergeSource: boolean;
  isSurviving: boolean;
}

export interface SqliteMigrationRecordRule {
  isDropped?: boolean;
  isMergeSource?: boolean;
  isSurviving?: boolean;
  action: SqliteMigrationRecordAction;
}

export const SQLITE_MIGRATION_RECORD_RULES: readonly SqliteMigrationRecordRule[] = [
  { isDropped: true, action: 'DROP' },
  { isMergeSource: true, action: 'MERGE_SOURCE' },
  { isSurviving: true, action: 'KEEP' },
  { action: 'SKIP' },
];

export function decideMigrationRecordAction(
  facts: SqliteMigrationRecordFacts,
  rules: readonly SqliteMigrationRecordRule[] = SQLITE_MIGRATION_RECORD_RULES,
): SqliteMigrationRecordAction {
  return decideWorkspaceOrdered(rules, { ...facts })?.action ?? 'SKIP';
}
