// @policy-table
import { asTrimmedString, assertCondition, failWith, findMatchingRule, isRecord, normalizeKey } from './casdoor-auth-policy';

export type RelayUserRole = 'admin' | 'user';
export type GlobalPrimaryNetwork = 'lan' | 'wan';

export interface DeviceQuotaStatus {
  used: number;
  limit: number | null;
  unlimited: boolean;
  remaining: number | null;
}

export function normalizeRole(value: string | undefined): RelayUserRole {
  return value === 'admin' ? 'admin' : 'user';
}

export function normalizeMaxDevices(value: number | null | undefined): number | null {
  const unset = value === null || value === undefined;
  assertCondition(
    unset || (Number.isInteger(value) && value >= 0),
    () => new Error('maxDevices must be a non-negative integer or null'),
  );
  return unset ? null : value;
}

export function normalizePrimaryNetwork(value: unknown): GlobalPrimaryNetwork {
  const normalized = normalizeKey(value);
  assertCondition(
    normalized === 'lan' || normalized === 'wan',
    () => new Error('primaryNetwork must be "lan" or "wan"'),
  );
  return normalized as GlobalPrimaryNetwork;
}

export function normalizeUpdatedAtMs(value: unknown, fallbackNowMs: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : Math.max(1, Math.floor(fallbackNowMs));
}

export function normalizeOptionalDeviceId(value: unknown): string | undefined {
  const trimmed = asTrimmedString(value);
  return trimmed ? trimmed.slice(0, 128) : undefined;
}

export function safeParseJson<T>(raw: string | null | undefined, fallback: T): T {
  const attempt = (text: string): T => {
    try {
      return JSON.parse(text) as T;
    } catch {
      return fallback;
    }
  };
  return typeof raw === 'string' && raw.trim().length > 0 ? attempt(raw) : fallback;
}

export function parseJsonArray<T>(raw: string | null | undefined): T[] {
  const parsed = safeParseJson<unknown>(raw, []);
  return Array.isArray(parsed) ? (parsed as T[]) : [];
}

export function latestTimestamp(left: string, right: string): string {
  return right.localeCompare(left) > 0 ? right : left;
}

export function hasNonEmptyJsonArray(raw: string | null | undefined): boolean {
  return parseJsonArray<unknown>(raw).length > 0;
}

export function computeQuotaStatus(
  role: RelayUserRole,
  maxDevices: number | null,
  used: number,
  defaultMaxDevices: number,
): DeviceQuotaStatus {
  const limit = maxDevices ?? defaultMaxDevices;
  return role === 'admin'
    ? { used, limit: null, unlimited: true, remaining: null }
    : { used, limit, unlimited: false, remaining: Math.max(0, limit - used) };
}

const CONFLICT_COUNTERS: readonly number[] = Array.from({ length: 1000 }, (_value, idx) => idx + 2);

export function uniqueConflictDeviceId(
  existing: ReadonlyMap<string, unknown>,
  baseDeviceId: string,
  sourceUserId: string,
): string {
  const shortSuffix = sourceUserId.slice(0, 8).replace(/[^a-zA-Z0-9]/g, '') || 'src';
  const baseCandidate = `${baseDeviceId}-merged-${shortSuffix}`;
  const numbered = CONFLICT_COUNTERS.find((counter) => !existing.has(`${baseCandidate}-${counter}`));
  return existing.has(baseCandidate)
    ? `${baseCandidate}-${numbered ?? Date.now()}`
    : baseCandidate;
}

export function uniqueMergedLayoutName(
  takenNames: ReadonlySet<string>,
  originalName: string,
): string {
  const baseCandidate = `${originalName} (merged)`;
  const numbered = CONFLICT_COUNTERS.find(
    (counter) => !takenNames.has(normalizeKey(`${originalName} (merged ${counter})`)),
  );
  return takenNames.has(normalizeKey(baseCandidate))
    ? `${originalName} (merged ${numbered ?? Date.now()})`
    : baseCandidate;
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
  return findMatchingRule(rules, {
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
  return findMatchingRule(rules, facts)?.action ?? 'REJECT_MISSING_TARGET';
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
  return findMatchingRule(rules, facts)?.action ?? 'REJECT_NOT_FOUND';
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
  return findMatchingRule(rules, facts)?.action ?? 'CREATE_NEW';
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

export function parseMigrationCliArgs(
  argv: readonly string[],
  table: readonly MigrationCliFlagSpec[] = SQLITE_MIGRATION_CLI_FLAG_TABLE,
): ParsedMigrationCliArgs {
  const specByFlag = new Map<string, MigrationCliFlagSpec>(table.map((spec) => [spec.flag, spec]));
  const state = argv.reduce<{ result: ParsedMigrationCliArgs; skipNext: boolean }>(
    (acc, arg, index) => {
      const spec = acc.skipNext ? undefined : specByFlag.get(arg);
      const nextVal = spec && spec.takesValue ? argv[index + 1] : undefined;
      const shouldConsumeValue = Boolean(spec && spec.takesValue && nextVal);
      const nextResult: ParsedMigrationCliArgs = !spec
        ? acc.result
        : spec.field === 'dryRun'
          ? { ...acc.result, dryRun: true }
          : shouldConsumeValue
            ? { ...acc.result, [spec.field]: nextVal }
            : acc.result;
      return { result: nextResult, skipNext: shouldConsumeValue };
    },
    { result: { storeJsonPath: '', sqlitePath: '', backupDir: undefined, dryRun: false }, skipNext: false },
  ).result;
  assertCondition(
    Boolean(state.storeJsonPath && state.sqlitePath),
    () => new Error('Usage: migrate-store-to-sqlite --store <store.json> --sqlite <relay.db> [--backup-dir <dir>] [--dry-run]'),
  );
  return state;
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
  return findMatchingRule(rules, facts)?.action ?? 'SKIP';
}

export function extractRecord(raw: unknown): Record<string, unknown> {
  return isRecord(raw) ? raw : {};
}

export function throwMigrationError(error: Error): never {
  return failWith(error);
}
