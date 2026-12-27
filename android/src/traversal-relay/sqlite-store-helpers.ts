// Runtime helpers/parsers for SQLite relay store; decision tables live in sqlite-store-policy.ts.
import { asTrimmedString, assertCondition, failWith, isRecord, normalizeKey } from './casdoor-auth-helpers';
import {
  SQLITE_MIGRATION_CLI_FLAG_TABLE,
  type DeviceQuotaStatus,
  type GlobalPrimaryNetwork,
  type MigrationCliFlagSpec,
  type ParsedMigrationCliArgs,
  type RelayUserRole,
} from './sqlite-store-policy';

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

export function extractRecord(raw: unknown): Record<string, unknown> {
  return isRecord(raw) ? raw : {};
}

export function throwMigrationError(error: Error): never {
  return failWith(error);
}
