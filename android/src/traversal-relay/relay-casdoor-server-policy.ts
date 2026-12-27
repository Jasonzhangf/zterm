// @policy-table
import { SlotConfigValidationError } from '@zterm/shared/connection/cli-slot-config';
import { LayoutSyncValidationError } from '@zterm/shared/workspace/synced-layout';
import { CasdoorAuthError, type CasdoorWebhookEventKind } from './casdoor-auth';
import { findMatchingRule } from './casdoor-auth-policy';
import { SyncedLayoutConflictError, SyncedLayoutNotFoundError } from './layout-sync-store';
import { SlotConfigPersistenceError, SlotConfigUnavailableError } from './slot-config-store';
import {
  DeviceQuotaExceededError,
  RelayDeviceMergeError,
  RelayDeviceNotFoundError,
} from './sqlite-store';
import { DeviceCleanupRejectedError, MachineIdentityError } from './store';

// ---------------------------------------------------------------------------
// 1. Auth Source Resolution Rules
// ---------------------------------------------------------------------------

export type RelayAuthSourceAction = 'REJECT_MISSING_TOKEN' | 'CASDOOR' | 'LEGACY';

export interface RelayAuthSourceFacts {
  hasToken: boolean;
  isCasdoorMode: boolean;
}

export interface RelayAuthSourceRule {
  hasToken?: boolean;
  isCasdoorMode?: boolean;
  action: RelayAuthSourceAction;
}

export const RELAY_AUTH_SOURCE_RULES: readonly RelayAuthSourceRule[] = [
  { hasToken: false, action: 'REJECT_MISSING_TOKEN' },
  { isCasdoorMode: true, action: 'CASDOOR' },
  { action: 'LEGACY' },
];

export function decideRelayAuthSource(
  facts: RelayAuthSourceFacts,
  rules: readonly RelayAuthSourceRule[] = RELAY_AUTH_SOURCE_RULES,
): RelayAuthSourceAction {
  return findMatchingRule(rules, facts)?.action ?? 'REJECT_MISSING_TOKEN';
}

// ---------------------------------------------------------------------------
// 2. Casdoor User Upsert Rules
// ---------------------------------------------------------------------------

export type RelayCasdoorUserUpsertAction = 'CREATE' | 'UPDATE' | 'KEEP';

export interface RelayCasdoorUserUpsertFacts {
  hasExisting: boolean;
  subChanged: boolean;
  emailChanged: boolean;
  roleChanged: boolean;
}

export interface RelayCasdoorUserUpsertRule {
  hasExisting?: boolean;
  needsSync?: boolean;
  action: RelayCasdoorUserUpsertAction;
}

export const RELAY_CASDOOR_USER_UPSERT_RULES: readonly RelayCasdoorUserUpsertRule[] = [
  { hasExisting: false, action: 'CREATE' },
  { needsSync: true, action: 'UPDATE' },
  { action: 'KEEP' },
];

export function decideCasdoorUserUpsertAction(
  facts: RelayCasdoorUserUpsertFacts,
  rules: readonly RelayCasdoorUserUpsertRule[] = RELAY_CASDOOR_USER_UPSERT_RULES,
): RelayCasdoorUserUpsertAction {
  const needsSync = facts.subChanged || facts.emailChanged || facts.roleChanged;
  return findMatchingRule(rules, { hasExisting: facts.hasExisting, needsSync })?.action ?? 'KEEP';
}

// ---------------------------------------------------------------------------
// 3. Admin & Cross-Account Guard Rules
// ---------------------------------------------------------------------------

export type RelayAdminGuardAction = 'ALLOW' | 'REJECT_UNAUTHENTICATED' | 'REJECT_FORBIDDEN';

export interface RelayAdminGuardFacts {
  authenticated: boolean;
  isAdmin: boolean;
  sameAccount: boolean;
}

export interface RelayAdminGuardRule {
  authenticated?: boolean;
  sameAccount?: boolean;
  isAdmin?: boolean;
  action: RelayAdminGuardAction;
}

export const RELAY_ADMIN_GUARD_RULES: readonly RelayAdminGuardRule[] = [
  { authenticated: false, action: 'REJECT_UNAUTHENTICATED' },
  { sameAccount: true, action: 'ALLOW' },
  { isAdmin: true, action: 'ALLOW' },
  { action: 'REJECT_FORBIDDEN' },
];

export function decideAdminGuard(
  facts: RelayAdminGuardFacts,
  rules: readonly RelayAdminGuardRule[] = RELAY_ADMIN_GUARD_RULES,
): RelayAdminGuardAction {
  return findMatchingRule(rules, facts)?.action ?? 'REJECT_FORBIDDEN';
}

// ---------------------------------------------------------------------------
// 4. Casdoor Webhook Execution Plan
// ---------------------------------------------------------------------------

export type RelayWebhookExecutionAction =
  | 'WEBHOOK_DISABLED'
  | 'UNAUTHORIZED'
  | 'DISABLE_AND_DISCONNECT'
  | 'ENABLE'
  | 'REVOKE_AND_DISCONNECT'
  | 'NOOP';

export interface RelayWebhookExecutionFacts {
  enabled: boolean;
  secretValid: boolean;
  eventKind: CasdoorWebhookEventKind;
}

export interface RelayWebhookExecutionPlan {
  action: RelayWebhookExecutionAction;
  statusCode: number;
  disabledValue?: boolean;
  disconnectReason?: string;
  auditAction?: string;
}

export interface RelayWebhookExecutionRule {
  enabled?: boolean;
  secretValid?: boolean;
  eventKinds?: readonly CasdoorWebhookEventKind[];
  action: RelayWebhookExecutionAction;
  statusCode: number;
  disabledValue?: boolean;
  disconnectReason?: string;
  auditAction?: string;
}

export const RELAY_WEBHOOK_EXECUTION_RULES: readonly RelayWebhookExecutionRule[] = [
  { enabled: false, action: 'WEBHOOK_DISABLED', statusCode: 404 },
  { secretValid: false, action: 'UNAUTHORIZED', statusCode: 401 },
  {
    eventKinds: ['disable'],
    action: 'DISABLE_AND_DISCONNECT',
    statusCode: 200,
    disabledValue: true,
    disconnectReason: 'account disabled',
    auditAction: 'webhook.disable',
  },
  {
    eventKinds: ['delete'],
    action: 'DISABLE_AND_DISCONNECT',
    statusCode: 200,
    disabledValue: true,
    disconnectReason: 'account disabled',
    auditAction: 'webhook.delete',
  },
  {
    eventKinds: ['enable'],
    action: 'ENABLE',
    statusCode: 200,
    disabledValue: false,
  },
  {
    eventKinds: ['logout'],
    action: 'REVOKE_AND_DISCONNECT',
    statusCode: 200,
    disconnectReason: 'session logged out',
  },
  { action: 'NOOP', statusCode: 200 },
];

export function decideWebhookExecutionPlan(
  facts: RelayWebhookExecutionFacts,
  rules: readonly RelayWebhookExecutionRule[] = RELAY_WEBHOOK_EXECUTION_RULES,
): RelayWebhookExecutionPlan {
  const matched = findMatchingRule(
    rules.filter((rule) => rule.eventKinds === undefined || rule.eventKinds.includes(facts.eventKind)),
    { enabled: facts.enabled, secretValid: facts.secretValid },
  );
  return matched
    ? {
      action: matched.action,
      statusCode: matched.statusCode,
      ...(matched.disabledValue !== undefined ? { disabledValue: matched.disabledValue } : {}),
      ...(matched.disconnectReason !== undefined ? { disconnectReason: matched.disconnectReason } : {}),
      ...(matched.auditAction !== undefined ? { auditAction: matched.auditAction } : {}),
    }
    : { action: 'NOOP', statusCode: 200 };
}

// ---------------------------------------------------------------------------
// 5. Declarative API Error Mapper Table
// ---------------------------------------------------------------------------

export interface MappedApiErrorResponse {
  statusCode: number;
  body: Record<string, unknown>;
  logUnexpected: boolean;
}

export interface RelayApiErrorMapperRow {
  readonly id: string;
  readonly match: (error: unknown) => boolean;
  readonly map: (error: unknown) => MappedApiErrorResponse;
}

export function isApiRouteErrorLike(
  error: unknown,
): error is { name: string; statusCode: number; code: string; message: string } {
  return (
    error instanceof Error &&
    error.name === 'ApiRouteError' &&
    typeof (error as { statusCode?: unknown }).statusCode === 'number' &&
    typeof (error as { code?: unknown }).code === 'string'
  );
}

export const RELAY_API_ERROR_MAPPER_TABLE: readonly RelayApiErrorMapperRow[] = [
  {
    id: 'api-route-error',
    match: isApiRouteErrorLike,
    map: (error) => {
      const e = error as { statusCode: number; code: string; message: string };
      return {
        statusCode: e.statusCode,
        body: { ok: false, error: { code: e.code, message: e.message } },
        logUnexpected: false,
      };
    },
  },
  {
    id: 'slot-config-validation',
    match: (error) => error instanceof SlotConfigValidationError,
    map: (error) => ({
      statusCode: 400,
      body: { ok: false, error: { code: 'invalid_slot_config', message: (error as Error).message } },
      logUnexpected: false,
    }),
  },
  {
    id: 'slot-config-unavailable',
    match: (error) => error instanceof SlotConfigUnavailableError,
    map: () => ({
      statusCode: 503,
      body: { ok: false, error: { code: 'slot_config_unavailable', message: 'slot config is unavailable' } },
      logUnexpected: false,
    }),
  },
  {
    id: 'slot-config-persistence',
    match: (error) => error instanceof SlotConfigPersistenceError,
    map: () => ({
      statusCode: 503,
      body: { ok: false, error: { code: 'persistence_failed', message: 'slot config persistence failed' } },
      logUnexpected: false,
    }),
  },
  {
    id: 'layout-sync-validation',
    match: (error) => error instanceof LayoutSyncValidationError,
    map: (error) => ({
      statusCode: 400,
      body: { ok: false, error: { code: 'invalid_layout_sync', message: (error as Error).message } },
      logUnexpected: false,
    }),
  },
  {
    id: 'synced-layout-not-found',
    match: (error) => error instanceof SyncedLayoutNotFoundError,
    map: (error) => {
      const e = error as SyncedLayoutNotFoundError;
      return {
        statusCode: 404,
        body: { ok: false, error: { code: e.code, message: e.message } },
        logUnexpected: false,
      };
    },
  },
  {
    id: 'synced-layout-conflict',
    match: (error) => error instanceof SyncedLayoutConflictError,
    map: (error) => {
      const e = error as SyncedLayoutConflictError;
      return {
        statusCode: 409,
        body: { ok: false, error: { code: e.code, message: e.message }, current: e.current },
        logUnexpected: false,
      };
    },
  },
  {
    id: 'device-cleanup-rejected',
    match: (error) => error instanceof DeviceCleanupRejectedError,
    map: () => ({
      statusCode: 409,
      body: { ok: false, error: { code: 'device_cleanup_rejected', message: 'device cleanup rejected' } },
      logUnexpected: false,
    }),
  },
  {
    id: 'machine-identity-error',
    match: (error) => error instanceof MachineIdentityError,
    map: (error) => {
      const e = error as MachineIdentityError;
      return {
        statusCode: e.statusCode,
        body: { ok: false, error: { code: e.code, message: e.message } },
        logUnexpected: false,
      };
    },
  },
  {
    id: 'device-quota-exceeded',
    match: (error) => error instanceof DeviceQuotaExceededError,
    map: (error) => {
      const e = error as DeviceQuotaExceededError;
      return {
        statusCode: e.statusCode,
        body: {
          ok: false,
          code: e.code,
          error: { code: e.code, message: e.message, used: e.used, limit: e.limit },
        },
        logUnexpected: false,
      };
    },
  },
  {
    id: 'device-not-found-or-merge',
    match: (error) => error instanceof RelayDeviceNotFoundError || error instanceof RelayDeviceMergeError,
    map: (error) => {
      const e = error as RelayDeviceNotFoundError | RelayDeviceMergeError;
      return {
        statusCode: e.statusCode,
        body: { ok: false, code: e.code, error: { code: e.code, message: e.message } },
        logUnexpected: false,
      };
    },
  },
  {
    id: 'casdoor-auth-error',
    match: (error) => error instanceof CasdoorAuthError,
    map: (error) => {
      const e = error as CasdoorAuthError;
      return {
        statusCode: e.statusCode,
        body: { ok: false, code: e.code, error: { code: e.code, message: e.message } },
        logUnexpected: false,
      };
    },
  },
];

export function mapRelayApiError(
  error: unknown,
  table: readonly RelayApiErrorMapperRow[] = RELAY_API_ERROR_MAPPER_TABLE,
): MappedApiErrorResponse {
  const matched = table.find((row) => row.match(error));
  return matched
    ? matched.map(error)
    : {
      statusCode: 503,
      body: { ok: false, error: { code: 'persistence_failed', message: 'relay persistence failed' } },
      logUnexpected: true,
    };
}

// ---------------------------------------------------------------------------
// 6. WebSocket Quota Admission Rules
// ---------------------------------------------------------------------------

export type RelayWsQuotaAdmissionAction = 'ALLOW' | 'REJECT_DISABLED' | 'REJECT_QUOTA';

export interface RelayWsQuotaAdmissionFacts {
  accountDisabled: boolean;
  quotaExceeded: boolean;
}

export interface RelayWsQuotaAdmissionDecision {
  action: RelayWsQuotaAdmissionAction;
  closeCode?: number;
  closeReason?: string;
}

export interface RelayWsQuotaAdmissionRule {
  accountDisabled?: boolean;
  quotaExceeded?: boolean;
  action: RelayWsQuotaAdmissionAction;
  closeCode?: number;
  closeReason?: string;
}

export const RELAY_WS_QUOTA_ADMIT_RULES: readonly RelayWsQuotaAdmissionRule[] = [
  { accountDisabled: true, action: 'REJECT_DISABLED', closeCode: 4001, closeReason: 'account disabled' },
  { quotaExceeded: true, action: 'REJECT_QUOTA', closeCode: 4003, closeReason: 'device quota exceeded' },
  { action: 'ALLOW' },
];

export function decideWsQuotaAdmission(
  facts: RelayWsQuotaAdmissionFacts,
  rules: readonly RelayWsQuotaAdmissionRule[] = RELAY_WS_QUOTA_ADMIT_RULES,
): RelayWsQuotaAdmissionDecision {
  const matched = findMatchingRule(rules, facts);
  return matched
    ? {
      action: matched.action,
      ...(matched.closeCode !== undefined ? { closeCode: matched.closeCode } : {}),
      ...(matched.closeReason !== undefined ? { closeReason: matched.closeReason } : {}),
    }
    : { action: 'REJECT_QUOTA', closeCode: 4003, closeReason: 'device quota exceeded' };
}
