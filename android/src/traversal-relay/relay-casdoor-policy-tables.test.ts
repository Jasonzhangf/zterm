import { describe, expect, it } from 'vitest';
import {
  TURN_ISSUE_MODE_RULES,
  TURN_VERIFY_RULES,
  decideTurnIssueMode,
  decideTurnVerifyOutcome,
} from './turn-credentials';
import {
  CASDOOR_ENV_MODE_RULES,
  CASDOOR_IDENTITY_ALLOW_RULES,
  CASDOOR_JWKS_REFRESH_RULES,
  CASDOOR_JWT_ALG_TABLE,
  CASDOOR_TOKEN_VALIDATION_RULES,
  CASDOOR_WEBHOOK_EVENT_RULES,
  classifyCasdoorWebhookEvent,
  decideCasdoorEnvMode,
  decideIdentityAllowed,
  decideJwksRefreshAction,
  decideTokenValidation,
  resolveJwtAlgSpec,
} from './casdoor-auth-policy';
import {
  SQLITE_CASDOOR_USER_SYNC_RULES,
  SQLITE_DEVICE_MERGE_RULES,
  SQLITE_DEVICE_MUTATION_RULES,
  SQLITE_DEVICE_QUOTA_RULES,
  SQLITE_MIGRATION_CLI_FLAG_TABLE,
  SQLITE_MIGRATION_RECORD_RULES,
  decideCasdoorUserSyncAction,
  decideDeviceMergePlan,
  decideDeviceMutationAdmission,
  decideDeviceQuotaAdmission,
  decideMigrationRecordAction,
} from './sqlite-store-policy';
import { parseMigrationCliArgs } from './sqlite-store-helpers';
import {
  RELAY_ADMIN_GUARD_RULES,
  RELAY_API_ERROR_MAPPER_TABLE,
  RELAY_AUTH_SOURCE_RULES,
  RELAY_CASDOOR_USER_UPSERT_RULES,
  RELAY_WEBHOOK_EXECUTION_RULES,
  RELAY_WS_QUOTA_ADMIT_RULES,
  decideAdminGuard,
  decideCasdoorUserUpsertAction,
  decideRelayAuthSource,
  decideWebhookExecutionPlan,
  decideWsQuotaAdmission,
  mapRelayApiError,
} from './relay-casdoor-server-policy';
import { CasdoorAuthError } from './casdoor-auth';
import { DeviceQuotaExceededError, RelayDeviceMergeError, RelayDeviceNotFoundError } from './sqlite-store';

describe('Relay Casdoor @policy-table owners & table-swap tests', () => {
  it('turn-credentials policy tables decide modes/verification and respond to table swaps', () => {
    expect(decideTurnIssueMode({ hasUrls: false, hasSharedSecret: true, hasStaticUsername: true, hasStaticCredential: true })).toBe('NONE');
    expect(decideTurnIssueMode({ hasUrls: true, hasSharedSecret: true, hasStaticUsername: false, hasStaticCredential: false })).toBe('EPHEMERAL');
    expect(decideTurnIssueMode({ hasUrls: true, hasSharedSecret: false, hasStaticUsername: true, hasStaticCredential: true })).toBe('STATIC');
    expect(decideTurnIssueMode(
      { hasUrls: true, hasSharedSecret: true, hasStaticUsername: false, hasStaticCredential: false },
      [{ hasSharedSecret: true, mode: 'STATIC' }],
    )).toBe('STATIC');
    expect(TURN_ISSUE_MODE_RULES.length).toBeGreaterThanOrEqual(4);

    const okVerify = { hasSecret: true, hasValidSeparator: true, validExpiryDigits: true, hasUserId: true, isExpired: false, credentialMatches: true };
    expect(decideTurnVerifyOutcome(okVerify)).toEqual({ valid: true });
    expect(decideTurnVerifyOutcome({ ...okVerify, isExpired: true })).toEqual({ valid: false, reason: 'expired' });
    expect(decideTurnVerifyOutcome(
      { ...okVerify, isExpired: true },
      [{ isExpired: true, valid: true }],
    )).toEqual({ valid: true });
    expect(TURN_VERIFY_RULES.length).toBeGreaterThanOrEqual(6);
  });

  it('casdoor-auth-policy tables cover all 6 tables and flip on table swaps', () => {
    expect(decideCasdoorEnvMode({ rawMode: 'local', hasEndpoint: true })).toEqual({ mode: 'local', useConfig: false });
    expect(decideCasdoorEnvMode({ rawMode: '', hasEndpoint: true })).toEqual({ mode: 'casdoor', useConfig: true });
    expect(decideCasdoorEnvMode(
      { rawMode: 'local', hasEndpoint: true },
      [{ mode: 'casdoor', useConfig: true }],
    )).toEqual({ mode: 'casdoor', useConfig: true });
    expect(CASDOOR_ENV_MODE_RULES.length).toBeGreaterThanOrEqual(4);

    expect(resolveJwtAlgSpec('RS256')?.kty).toBe('RSA');
    expect(resolveJwtAlgSpec('HS256')).toBeUndefined();
    expect(resolveJwtAlgSpec('HS256', { ...CASDOOR_JWT_ALG_TABLE, HS256: { kty: 'RSA' } })?.kty).toBe('RSA');

    const validClaims = {
      hasNumericExp: true, isExpired: false, hasNbf: false, hasNumericNbf: false,
      isNotYetValid: false, hasIss: true, issMatches: true, hasAud: true, audMatches: true,
      isForbidden: false, isDeleted: false, hasSub: true,
    };
    expect(decideTokenValidation(validClaims)).toEqual({ ok: true });
    expect(decideTokenValidation({ ...validClaims, isForbidden: true })).toMatchObject({ ok: false, code: 'user_forbidden', statusCode: 403 });
    expect(decideTokenValidation(
      { ...validClaims, isForbidden: true },
      [{ isForbidden: true, outcome: { ok: true } }],
    )).toEqual({ ok: true });
    expect(CASDOOR_TOKEN_VALIDATION_RULES.length).toBeGreaterThanOrEqual(7);

    expect(decideJwksRefreshAction({ isStale: true, hasKid: false, kidFound: false, cooldownElapsed: false })).toBe('REFRESH_STALE');
    expect(decideJwksRefreshAction({ isStale: false, hasKid: true, kidFound: false, cooldownElapsed: true })).toBe('REFRESH_UNKNOWN_KID');
    expect(decideJwksRefreshAction({ isStale: false, hasKid: true, kidFound: false, cooldownElapsed: false })).toBe('COOLDOWN_SKIP');
    expect(decideJwksRefreshAction(
      { isStale: false, hasKid: true, kidFound: false, cooldownElapsed: false },
      [{ action: 'REFRESH_UNKNOWN_KID' }],
    )).toBe('REFRESH_UNKNOWN_KID');
    expect(CASDOOR_JWKS_REFRESH_RULES.length).toBeGreaterThanOrEqual(4);

    const allowedFacts = { isExpired: false, isDisabled: false, isTokenRevoked: false, isUserRevoked: false };
    expect(decideIdentityAllowed(allowedFacts)).toEqual({ allowed: true });
    expect(decideIdentityAllowed({ ...allowedFacts, isUserRevoked: true })).toEqual({ allowed: false, reason: 'revoked' });
    expect(decideIdentityAllowed(
      { ...allowedFacts, isUserRevoked: true },
      [{ isUserRevoked: true, result: { allowed: true } }],
    )).toEqual({ allowed: true });
    expect(CASDOOR_IDENTITY_ALLOW_RULES.length).toBeGreaterThanOrEqual(5);

    expect(classifyCasdoorWebhookEvent({ normalizedAction: 'update-user', isDeleted: false, isForbidden: true, hasExplicitUnforbidden: false })).toBe('disable');
    expect(classifyCasdoorWebhookEvent({ normalizedAction: 'update-user', isDeleted: false, isForbidden: false, hasExplicitUnforbidden: true })).toBe('enable');
    expect(classifyCasdoorWebhookEvent(
      { normalizedAction: 'update-user', isDeleted: false, isForbidden: true, hasExplicitUnforbidden: false },
      [{ normalizedAction: 'update-user', kind: 'ignore' }],
    )).toBe('ignore');
    expect(CASDOOR_WEBHOOK_EVENT_RULES.length).toBeGreaterThanOrEqual(9);
  });

  it('sqlite-store-policy tables cover quota, merge, mutation, user sync, CLI, and migration record rules', () => {
    expect(decideDeviceQuotaAdmission({ hasExistingDevice: true, accountDisabled: true, unlimited: false, used: 10, limit: 1 })).toBe('ALLOW_EXISTING');
    expect(decideDeviceQuotaAdmission({ hasExistingDevice: false, accountDisabled: true, unlimited: true, used: 0, limit: null })).toBe('REJECT_DISABLED');
    expect(decideDeviceQuotaAdmission({ hasExistingDevice: false, accountDisabled: false, unlimited: false, used: 5, limit: 5 })).toBe('REJECT_QUOTA_EXCEEDED');
    expect(decideDeviceQuotaAdmission(
      { hasExistingDevice: false, accountDisabled: false, unlimited: false, used: 5, limit: 5 },
      [{ action: 'ALLOW_INSERT' }],
    )).toBe('ALLOW_INSERT');
    expect(SQLITE_DEVICE_QUOTA_RULES.length).toBeGreaterThanOrEqual(4);

    const mergeOk = { hasTargetId: true, hasSources: true, includesSelf: false, targetExists: true, allSourcesExist: true, crossAccountMismatch: false };
    expect(decideDeviceMergePlan(mergeOk)).toBe('MERGE');
    expect(decideDeviceMergePlan({ ...mergeOk, includesSelf: true })).toBe('REJECT_SELF_MERGE');
    expect(decideDeviceMergePlan({ ...mergeOk, crossAccountMismatch: true })).toBe('REJECT_CROSS_ACCOUNT');
    expect(decideDeviceMergePlan({ ...mergeOk, crossAccountMismatch: true }, [{ action: 'MERGE' }])).toBe('MERGE');
    expect(SQLITE_DEVICE_MERGE_RULES.length).toBeGreaterThanOrEqual(6);

    expect(decideDeviceMutationAdmission({ hasDeviceId: true, deviceExists: true, ownerMatches: false })).toBe('REJECT_WRONG_OWNER');
    expect(decideDeviceMutationAdmission({ hasDeviceId: true, deviceExists: true, ownerMatches: false }, [{ action: 'ALLOW' }])).toBe('ALLOW');
    expect(SQLITE_DEVICE_MUTATION_RULES.length).toBeGreaterThanOrEqual(4);

    expect(decideCasdoorUserSyncAction({ hasByCasdoorSub: true, hasByUsername: true })).toBe('UPDATE_BY_SUB');
    expect(decideCasdoorUserSyncAction({ hasByCasdoorSub: false, hasByUsername: true })).toBe('MIGRATE_BY_USERNAME');
    expect(decideCasdoorUserSyncAction({ hasByCasdoorSub: false, hasByUsername: true }, [{ action: 'CREATE_NEW' }])).toBe('CREATE_NEW');
    expect(SQLITE_CASDOOR_USER_SYNC_RULES.length).toBeGreaterThanOrEqual(3);

    expect(parseMigrationCliArgs(['--store', 'a.json', '--sqlite', 'b.db', '--dry-run'])).toEqual({
      storeJsonPath: 'a.json', sqlitePath: 'b.db', backupDir: undefined, dryRun: true,
    });
    expect(parseMigrationCliArgs(
      ['-s', 'x.json', '-d', 'y.db'],
      [
        { flag: '-s', field: 'storeJsonPath', takesValue: true },
        { flag: '-d', field: 'sqlitePath', takesValue: true },
      ],
    )).toEqual({ storeJsonPath: 'x.json', sqlitePath: 'y.db', backupDir: undefined, dryRun: false });
    expect(SQLITE_MIGRATION_CLI_FLAG_TABLE.length).toBe(4);

    expect(decideMigrationRecordAction({ isDropped: true, isMergeSource: true, isSurviving: true })).toBe('DROP');
    expect(decideMigrationRecordAction({ isDropped: false, isMergeSource: true, isSurviving: true })).toBe('MERGE_SOURCE');
    expect(decideMigrationRecordAction({ isDropped: false, isMergeSource: false, isSurviving: true }, [{ action: 'SKIP' }])).toBe('SKIP');
    expect(SQLITE_MIGRATION_RECORD_RULES.length).toBeGreaterThanOrEqual(4);
  });

  it('relay-casdoor-server-policy tables cover auth source, upsert, admin guard, webhook, error map, and WS quota', () => {
    expect(decideRelayAuthSource({ hasToken: false, isCasdoorMode: true })).toBe('REJECT_MISSING_TOKEN');
    expect(decideRelayAuthSource({ hasToken: true, isCasdoorMode: true })).toBe('CASDOOR');
    expect(decideRelayAuthSource({ hasToken: true, isCasdoorMode: true }, [{ action: 'LEGACY' }])).toBe('LEGACY');
    expect(RELAY_AUTH_SOURCE_RULES.length).toBeGreaterThanOrEqual(3);

    expect(decideCasdoorUserUpsertAction({ hasExisting: false, subChanged: false, emailChanged: false, roleChanged: false })).toBe('CREATE');
    expect(decideCasdoorUserUpsertAction({ hasExisting: true, subChanged: false, emailChanged: true, roleChanged: false })).toBe('UPDATE');
    expect(decideCasdoorUserUpsertAction({ hasExisting: true, subChanged: false, emailChanged: true, roleChanged: false }, [{ action: 'KEEP' }])).toBe('KEEP');
    expect(RELAY_CASDOOR_USER_UPSERT_RULES.length).toBeGreaterThanOrEqual(3);

    expect(decideAdminGuard({ authenticated: false, isAdmin: true, sameAccount: true })).toBe('REJECT_UNAUTHENTICATED');
    expect(decideAdminGuard({ authenticated: true, isAdmin: false, sameAccount: false })).toBe('REJECT_FORBIDDEN');
    expect(decideAdminGuard({ authenticated: true, isAdmin: false, sameAccount: false }, [{ action: 'ALLOW' }])).toBe('ALLOW');
    expect(RELAY_ADMIN_GUARD_RULES.length).toBeGreaterThanOrEqual(4);

    expect(decideWebhookExecutionPlan({ enabled: true, secretValid: true, eventKind: 'disable' }).action).toBe('DISABLE_AND_DISCONNECT');
    expect(decideWebhookExecutionPlan({ enabled: true, secretValid: false, eventKind: 'disable' }).statusCode).toBe(401);
    expect(decideWebhookExecutionPlan(
      { enabled: true, secretValid: true, eventKind: 'disable' },
      [{ action: 'NOOP', statusCode: 204 }],
    )).toEqual({ action: 'NOOP', statusCode: 204 });
    expect(RELAY_WEBHOOK_EXECUTION_RULES.length).toBeGreaterThanOrEqual(6);

    expect(mapRelayApiError(new DeviceQuotaExceededError(5, 5)).statusCode).toBe(403);
    expect(mapRelayApiError(new RelayDeviceNotFoundError('d1')).statusCode).toBe(404);
    expect(mapRelayApiError(new RelayDeviceMergeError('bad')).statusCode).toBe(400);
    expect(mapRelayApiError(new CasdoorAuthError('token_expired', 'expired', 401)).statusCode).toBe(401);
    expect(mapRelayApiError(new Error('boom')).logUnexpected).toBe(true);
    expect(mapRelayApiError(new DeviceQuotaExceededError(5, 5), [{
      id: 'override',
      match: () => true,
      map: () => ({ statusCode: 429, body: { ok: false }, logUnexpected: false }),
    }]).statusCode).toBe(429);
    expect(RELAY_API_ERROR_MAPPER_TABLE.length).toBeGreaterThanOrEqual(12);

    expect(decideWsQuotaAdmission({ accountDisabled: true, quotaExceeded: false })).toMatchObject({ action: 'REJECT_DISABLED', closeCode: 4001 });
    expect(decideWsQuotaAdmission({ accountDisabled: false, quotaExceeded: true })).toMatchObject({ action: 'REJECT_QUOTA', closeCode: 4003 });
    expect(decideWsQuotaAdmission({ accountDisabled: false, quotaExceeded: true }, [{ action: 'ALLOW' }])).toEqual({ action: 'ALLOW' });
    expect(RELAY_WS_QUOTA_ADMIT_RULES.length).toBeGreaterThanOrEqual(3);
  });
});
