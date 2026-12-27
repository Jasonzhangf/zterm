// @policy-table
import { createHash, timingSafeEqual, type JsonWebKey } from 'node:crypto';

export type CasdoorAuthMode = 'casdoor' | 'local';
export type CasdoorRole = 'admin' | 'user';
export type CasdoorIdentityRejectionReason = 'disabled' | 'revoked' | 'expired' | 'token_revoked';
export type CasdoorWebhookEventKind = 'disable' | 'enable' | 'delete' | 'logout' | 'update' | 'ignore';
export type CasdoorAuthErrorCode =
  | 'invalid_token'
  | 'token_expired'
  | 'token_not_yet_valid'
  | 'unsupported_algorithm'
  | 'unknown_kid'
  | 'invalid_signature'
  | 'jwks_fetch_failed'
  | 'user_forbidden'
  | 'user_deleted'
  | 'oauth_error'
  | 'config_error';

export type HeaderRecord = Headers | Record<string, string | string[] | undefined>;

export interface AlgSpec {
  kty: 'RSA' | 'EC';
  crv?: string;
  dsaEncoding?: 'ieee-p1363';
  expectedSigBytes?: number;
}

export function asTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function normalizeKey(value: unknown): string {
  return asTrimmedString(value).toLowerCase();
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function normalizeEndpoint(raw: unknown): string {
  return asTrimmedString(raw).replace(/\/+$/, '');
}

export function parsePositiveInt(raw: unknown, fallback: number): number {
  const numeric = typeof raw === 'number' ? raw : Number.parseInt(asTrimmedString(raw), 10);
  return Number.isFinite(numeric) && numeric > 0 ? Math.floor(numeric) : fallback;
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf-8').digest('hex');
}

export function sha256Bytes(value: string): Buffer {
  return createHash('sha256').update(value, 'utf-8').digest();
}

export function constantTimeEquals(expected: string, actual: string): boolean {
  return timingSafeEqual(sha256Bytes(expected), sha256Bytes(actual));
}

export function hasAdminRole(roles: unknown): boolean {
  return Array.isArray(roles) && roles.some((entry: unknown): boolean => (
    typeof entry === 'string'
      ? entry.trim().toLowerCase() === 'admin'
      : isRecord(entry) && entry.isEnabled !== false && normalizeKey(entry.name) === 'admin'
  ));
}

export function readHeaderValue(headers: HeaderRecord, headerName: string): string {
  const lowerName = headerName.toLowerCase();
  const matchedEntry = headers instanceof Headers
    ? undefined
    : Object.entries(headers).find(([key]) => key.toLowerCase() === lowerName);
  const raw = headers instanceof Headers
    ? headers.get(lowerName)
    : matchedEntry?.[1];
  return Array.isArray(raw) ? asTrimmedString(raw[0]) : asTrimmedString(raw);
}

export function extractBearerToken(headerValue: string): string {
  return headerValue.toLowerCase().startsWith('bearer ') ? headerValue.slice(7).trim() : '';
}

export function parseOptionalJsonObject(value: unknown): Record<string, unknown> | null {
  const parseString = (raw: string): Record<string, unknown> | null => {
    try {
      const parsed: unknown = JSON.parse(raw);
      return isRecord(parsed) ? parsed : null;
    } catch {
      return null;
    }
  };
  return isRecord(value)
    ? value
    : typeof value === 'string' && value.trim().length > 0
      ? parseString(value)
      : null;
}

export function collectIdentityKeys(candidates: readonly unknown[]): string[] {
  return Array.from(new Set(candidates.map(normalizeKey).filter(Boolean)));
}

export function extractOAuthErrorMessage(payload: Record<string, unknown>, status: number): string {
  const found = [payload.error_description, payload.error, payload.msg, payload.message]
    .map(asTrimmedString)
    .find(Boolean);
  return found || `Casdoor OAuth request failed with status ${status}`;
}

export function failWith<T = never>(error: Error): T {
  throw error;
}

export function requireValue<T>(value: T | null | undefined, errorFactory: () => Error): T {
  return value !== null && value !== undefined ? value : failWith<T>(errorFactory());
}

export function assertCondition(condition: boolean, errorFactory: () => Error): void {
  void (condition || failWith<boolean>(errorFactory()));
}

export function findMatchingRule<TRule extends object, TFacts extends object>(
  rules: readonly TRule[],
  facts: TFacts,
): TRule | undefined {
  const keys = Object.keys(facts) as Array<keyof TFacts>;
  return rules.find((rule) => keys.every((key) => {
    const expected = (rule as Record<string, unknown>)[key as string];
    return expected === undefined || expected === facts[key];
  }));
}

// ---------------------------------------------------------------------------
// 1. Casdoor env mode resolution
// ---------------------------------------------------------------------------

export interface CasdoorEnvModeFacts {
  rawMode: string;
  hasEndpoint: boolean;
}

export interface CasdoorEnvModeRule {
  rawMode?: string;
  hasEndpoint?: boolean;
  mode: CasdoorAuthMode;
  useConfig: boolean;
}

export const CASDOOR_ENV_MODE_RULES: readonly CasdoorEnvModeRule[] = [
  { rawMode: 'local', mode: 'local', useConfig: false },
  { rawMode: 'casdoor', hasEndpoint: false, mode: 'casdoor', useConfig: false },
  { rawMode: 'casdoor', hasEndpoint: true, mode: 'casdoor', useConfig: true },
  { hasEndpoint: true, mode: 'casdoor', useConfig: true },
  { mode: 'local', useConfig: false },
];

export function decideCasdoorEnvMode(
  facts: CasdoorEnvModeFacts,
  rules: readonly CasdoorEnvModeRule[] = CASDOOR_ENV_MODE_RULES,
): { mode: CasdoorAuthMode; useConfig: boolean } {
  const matched = findMatchingRule(rules, facts);
  return matched ? { mode: matched.mode, useConfig: matched.useConfig } : { mode: 'local', useConfig: false };
}

// ---------------------------------------------------------------------------
// 2. JWT algorithm table & JWK compatibility
// ---------------------------------------------------------------------------

export const CASDOOR_JWT_ALG_TABLE: Readonly<Record<string, AlgSpec>> = {
  RS256: { kty: 'RSA' },
  ES256: { kty: 'EC', crv: 'P-256', dsaEncoding: 'ieee-p1363', expectedSigBytes: 64 },
};

export function resolveJwtAlgSpec(
  alg: string,
  table: Readonly<Record<string, AlgSpec>> = CASDOOR_JWT_ALG_TABLE,
): AlgSpec | undefined {
  return table[alg];
}

export function isJwkCompatibleWithAlg(jwk: JsonWebKey, alg: string, spec: AlgSpec): boolean {
  return (
    jwk.kty === spec.kty &&
    (typeof jwk.use !== 'string' || jwk.use === 'sig') &&
    (typeof jwk.alg !== 'string' || jwk.alg === alg) &&
    (!spec.crv || typeof jwk.crv !== 'string' || jwk.crv === spec.crv)
  );
}

// ---------------------------------------------------------------------------
// 3. JWT claims validation rules
// ---------------------------------------------------------------------------

export type CasdoorTokenValidationOutcome =
  | { ok: true }
  | { ok: false; code: CasdoorAuthErrorCode; message: string; statusCode: number };

export interface CasdoorTokenValidationFacts {
  hasNumericExp: boolean;
  isExpired: boolean;
  hasNbf: boolean;
  hasNumericNbf: boolean;
  isNotYetValid: boolean;
  isForbidden: boolean;
  isDeleted: boolean;
  hasSub: boolean;
}

export interface CasdoorTokenValidationRule {
  hasNumericExp?: boolean;
  isExpired?: boolean;
  hasNbf?: boolean;
  hasNumericNbf?: boolean;
  isNotYetValid?: boolean;
  isForbidden?: boolean;
  isDeleted?: boolean;
  hasSub?: boolean;
  outcome: CasdoorTokenValidationOutcome;
}

export const CASDOOR_TOKEN_VALIDATION_RULES: readonly CasdoorTokenValidationRule[] = [
  { hasNumericExp: false, outcome: { ok: false, code: 'invalid_token', message: 'JWT exp claim is required and must be numeric', statusCode: 401 } },
  { isExpired: true, outcome: { ok: false, code: 'token_expired', message: 'JWT has expired', statusCode: 401 } },
  { hasNbf: true, hasNumericNbf: false, outcome: { ok: false, code: 'invalid_token', message: 'JWT nbf claim must be numeric', statusCode: 401 } },
  { hasNbf: true, isNotYetValid: true, outcome: { ok: false, code: 'token_not_yet_valid', message: 'JWT is not yet valid', statusCode: 401 } },
  { isForbidden: true, outcome: { ok: false, code: 'user_forbidden', message: 'User account is forbidden', statusCode: 403 } },
  { isDeleted: true, outcome: { ok: false, code: 'user_deleted', message: 'User account is deleted', statusCode: 403 } },
  { hasSub: false, outcome: { ok: false, code: 'invalid_token', message: 'JWT missing subject identifier', statusCode: 401 } },
  { outcome: { ok: true } },
];

export function decideTokenValidation(
  facts: CasdoorTokenValidationFacts,
  rules: readonly CasdoorTokenValidationRule[] = CASDOOR_TOKEN_VALIDATION_RULES,
): CasdoorTokenValidationOutcome {
  return findMatchingRule(rules, facts)?.outcome
    ?? { ok: false, code: 'invalid_token', message: 'JWT rejected', statusCode: 401 };
}

// ---------------------------------------------------------------------------
// 4. JWKS refresh rules
// ---------------------------------------------------------------------------

export type CasdoorJwksRefreshAction = 'USE_CACHED' | 'REFRESH_STALE' | 'REFRESH_UNKNOWN_KID' | 'COOLDOWN_SKIP';

export interface CasdoorJwksRefreshFacts {
  isStale: boolean;
  hasKid: boolean;
  kidFound: boolean;
  cooldownElapsed: boolean;
}

export interface CasdoorJwksRefreshRule {
  isStale?: boolean;
  hasKid?: boolean;
  kidFound?: boolean;
  cooldownElapsed?: boolean;
  action: CasdoorJwksRefreshAction;
}

export const CASDOOR_JWKS_REFRESH_RULES: readonly CasdoorJwksRefreshRule[] = [
  { isStale: true, action: 'REFRESH_STALE' },
  { hasKid: true, kidFound: false, cooldownElapsed: true, action: 'REFRESH_UNKNOWN_KID' },
  { hasKid: true, kidFound: false, cooldownElapsed: false, action: 'COOLDOWN_SKIP' },
  { action: 'USE_CACHED' },
];

export function decideJwksRefreshAction(
  facts: CasdoorJwksRefreshFacts,
  rules: readonly CasdoorJwksRefreshRule[] = CASDOOR_JWKS_REFRESH_RULES,
): CasdoorJwksRefreshAction {
  return findMatchingRule(rules, facts)?.action ?? 'USE_CACHED';
}

// ---------------------------------------------------------------------------
// 5. Identity allow rules
// ---------------------------------------------------------------------------

export interface CasdoorIdentityAllowFacts {
  isExpired: boolean;
  isDisabled: boolean;
  isTokenRevoked: boolean;
  isUserRevoked: boolean;
}

export interface CasdoorIdentityAllowResult {
  allowed: boolean;
  reason?: CasdoorIdentityRejectionReason;
}

export interface CasdoorIdentityAllowRule {
  isExpired?: boolean;
  isDisabled?: boolean;
  isTokenRevoked?: boolean;
  isUserRevoked?: boolean;
  result: CasdoorIdentityAllowResult;
}

export const CASDOOR_IDENTITY_ALLOW_RULES: readonly CasdoorIdentityAllowRule[] = [
  { isExpired: true, result: { allowed: false, reason: 'expired' } },
  { isDisabled: true, result: { allowed: false, reason: 'disabled' } },
  { isTokenRevoked: true, result: { allowed: false, reason: 'token_revoked' } },
  { isUserRevoked: true, result: { allowed: false, reason: 'revoked' } },
  { result: { allowed: true } },
];

export function decideIdentityAllowed(
  facts: CasdoorIdentityAllowFacts,
  rules: readonly CasdoorIdentityAllowRule[] = CASDOOR_IDENTITY_ALLOW_RULES,
): CasdoorIdentityAllowResult {
  return findMatchingRule(rules, facts)?.result ?? { allowed: false, reason: 'disabled' };
}

// ---------------------------------------------------------------------------
// 6. Webhook event classification rules
// ---------------------------------------------------------------------------

export interface CasdoorWebhookEventFacts {
  normalizedAction: string;
  isDeleted: boolean;
  isForbidden: boolean;
  hasExplicitUnforbidden: boolean;
}

export interface CasdoorWebhookEventRule {
  normalizedAction?: string;
  isDeleted?: boolean;
  isForbidden?: boolean;
  hasExplicitUnforbidden?: boolean;
  kind: CasdoorWebhookEventKind;
}

export const CASDOOR_WEBHOOK_EVENT_RULES: readonly CasdoorWebhookEventRule[] = [
  { normalizedAction: 'delete-user', kind: 'delete' },
  { normalizedAction: 'disable-user', kind: 'disable' },
  { normalizedAction: 'enable-user', kind: 'enable' },
  { normalizedAction: 'add-user', kind: 'enable' },
  { normalizedAction: 'logout', kind: 'logout' },
  { normalizedAction: 'update-user', isDeleted: true, kind: 'delete' },
  { normalizedAction: 'update-user', isForbidden: true, kind: 'disable' },
  { normalizedAction: 'update-user', hasExplicitUnforbidden: true, kind: 'enable' },
  { normalizedAction: 'update-user', kind: 'update' },
  { kind: 'ignore' },
];

export function classifyCasdoorWebhookEvent(
  facts: CasdoorWebhookEventFacts,
  rules: readonly CasdoorWebhookEventRule[] = CASDOOR_WEBHOOK_EVENT_RULES,
): CasdoorWebhookEventKind {
  return findMatchingRule(rules, facts)?.kind ?? 'ignore';
}
