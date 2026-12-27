// @policy-table
import { decideWorkspaceOrdered } from '@zterm/shared/workspace/workspace-policy-wasm';
import { projectWsQuotaAdmissionDecision } from './relay-ws-quota-runtime';
import type { CasdoorWebhookEventKind } from './casdoor-auth';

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
  return decideWorkspaceOrdered(rules, { ...facts })?.action ?? 'REJECT_MISSING_TOKEN';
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
  return decideWorkspaceOrdered(rules, { hasExisting: facts.hasExisting, needsSync })?.action ?? 'KEEP';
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
  return decideWorkspaceOrdered(rules, { ...facts })?.action ?? 'REJECT_FORBIDDEN';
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
  eventKind?: CasdoorWebhookEventKind;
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
    eventKind: 'disable',
    action: 'DISABLE_AND_DISCONNECT',
    statusCode: 200,
    disabledValue: true,
    disconnectReason: 'account disabled',
    auditAction: 'webhook.disable',
  },
  {
    eventKind: 'delete',
    action: 'DISABLE_AND_DISCONNECT',
    statusCode: 200,
    disabledValue: true,
    disconnectReason: 'account disabled',
    auditAction: 'webhook.delete',
  },
  {
    eventKind: 'enable',
    action: 'ENABLE',
    statusCode: 200,
    disabledValue: false,
  },
  {
    eventKind: 'logout',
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
  const matched = decideWorkspaceOrdered(rules, {
    enabled: facts.enabled,
    secretValid: facts.secretValid,
    eventKind: facts.eventKind,
  });
  return {
    action: matched?.action ?? 'NOOP',
    statusCode: matched?.statusCode ?? 200,
    disabledValue: matched?.disabledValue,
    disconnectReason: matched?.disconnectReason,
    auditAction: matched?.auditAction,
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
  return projectWsQuotaAdmissionDecision(decideWorkspaceOrdered(rules, { ...facts }));
}

export { mapRelayApiError, RELAY_API_ERROR_MAPPER_TABLE, isApiRouteErrorLike } from './relay-api-error-mapper';
export type { MappedApiErrorResponse, RelayApiErrorMapperRow } from './relay-api-error-mapper';
