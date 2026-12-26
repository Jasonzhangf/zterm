import { createHash, createPublicKey, timingSafeEqual, verify, type JsonWebKey, type KeyObject } from 'node:crypto';

export type CasdoorAuthMode = 'casdoor' | 'local';

export type CasdoorRole = 'admin' | 'user';

export interface CasdoorConfig {
  endpoint: string;
  organization: string;
  clientId: string;
  clientSecret: string;
  redirectUri?: string;
  webhookSecret?: string;
  jwksCacheTtlMs?: number;
}

export interface ResolvedCasdoorEnv {
  mode: CasdoorAuthMode;
  config: CasdoorConfig | null;
}

export interface CasdoorVerifiedIdentity {
  sub: string;
  userId: string;
  username: string;
  email: string;
  role: CasdoorRole;
  isAdmin: boolean;
  isForbidden: boolean;
  exp: number;
  iat?: number;
  jti?: string;
  raw: Record<string, unknown>;
}

export type CasdoorIdentityRejectionReason = 'disabled' | 'revoked' | 'expired' | 'token_revoked';

export interface CasdoorIdentityCheckResult {
  allowed: boolean;
  reason?: CasdoorIdentityRejectionReason;
}

export interface CasdoorTokenResponse {
  accessToken: string;
  refreshToken?: string;
  idToken?: string;
  tokenType: string;
  expiresIn?: number;
  scope?: string;
  raw: Record<string, unknown>;
}

export type CasdoorWebhookEventKind = 'disable' | 'enable' | 'delete' | 'logout' | 'update' | 'ignore';

export interface CasdoorWebhookEvent {
  kind: CasdoorWebhookEventKind;
  subjectKeys: string[];
  isForbidden: boolean;
  isDeleted: boolean;
  action: string;
}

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

export class CasdoorAuthError extends Error {
  public constructor(
    public readonly code: CasdoorAuthErrorCode,
    message: string,
    public readonly statusCode: number = 401,
  ) {
    super(message);
    this.name = 'CasdoorAuthError';
  }
}

export const DEFAULT_CASDOOR_ORG = 'zterm';
export const DEFAULT_CASDOOR_JWKS_TTL_MS = 300_000;
export const DEFAULT_CASDOOR_CLOCK_SKEW_SECONDS = 30;
export const DEFAULT_CASDOOR_UNKNOWN_KID_COOLDOWN_MS = 10_000;
export const DEFAULT_CASDOOR_SCOPE = 'openid profile email';

const AUTH_MODE_LOOKUP: Readonly<Record<string, CasdoorAuthMode>> = {
  casdoor: 'casdoor',
  local: 'local',
};

interface AlgSpec {
  kty: 'RSA' | 'EC';
  crv?: string;
  dsaEncoding?: 'ieee-p1363';
  expectedSigBytes?: number;
}

const SUPPORTED_JWT_ALGS: Readonly<Record<string, AlgSpec>> = {
  RS256: { kty: 'RSA' },
  ES256: { kty: 'EC', crv: 'P-256', dsaEncoding: 'ieee-p1363', expectedSigBytes: 64 },
};

const WEBHOOK_ACTION_MAP: Readonly<Record<string, CasdoorWebhookEventKind>> = {
  'delete-user': 'delete',
  'disable-user': 'disable',
  'enable-user': 'enable',
  'add-user': 'enable',
  logout: 'logout',
};

const IDENTITY_TOKEN_DIGESTS = new WeakMap<CasdoorVerifiedIdentity, string>();

type HeaderRecord = Headers | Record<string, string | string[] | undefined>;

interface CachedJwkEntry {
  kid?: string;
  jwk: JsonWebKey;
  keyObject: KeyObject;
}

function asTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeKey(value: unknown): string {
  return asTrimmedString(value).toLowerCase();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeEndpoint(raw: unknown): string {
  return asTrimmedString(raw).replace(/\/+$/, '');
}

function parsePositiveInt(raw: unknown, fallback: number): number {
  const text = asTrimmedString(raw);
  if (!text) return fallback;
  const parsed = Number.parseInt(text, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf-8').digest('hex');
}

function sha256Bytes(value: string): Buffer {
  return createHash('sha256').update(value, 'utf-8').digest();
}

function constantTimeEquals(expected: string, actual: string): boolean {
  return timingSafeEqual(sha256Bytes(expected), sha256Bytes(actual));
}

function decodeBase64Url(segment: string): Buffer {
  if (!segment || !/^[A-Za-z0-9_-]+$/.test(segment)) {
    throw new CasdoorAuthError('invalid_token', 'Malformed base64url JWT segment', 401);
  }
  const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
  const paddingLength = (4 - (normalized.length % 4)) % 4;
  return Buffer.from(normalized + '='.repeat(paddingLength), 'base64');
}

function decodeJsonSegment(segment: string, label: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(decodeBase64Url(segment).toString('utf-8'));
    if (!isRecord(parsed)) {
      throw new CasdoorAuthError('invalid_token', `JWT ${label} must be a JSON object`, 401);
    }
    return parsed;
  } catch (error) {
    if (error instanceof CasdoorAuthError) throw error;
    throw new CasdoorAuthError('invalid_token', `JWT ${label} is not valid JSON`, 401);
  }
}

function isJwkCompatibleWithAlg(jwk: JsonWebKey, alg: string, spec: AlgSpec): boolean {
  if (jwk.kty !== spec.kty) return false;
  if (typeof jwk.use === 'string' && jwk.use !== 'sig') return false;
  if (typeof jwk.alg === 'string' && jwk.alg !== alg) return false;
  if (spec.crv && typeof jwk.crv === 'string' && jwk.crv !== spec.crv) return false;
  return true;
}

function hasAdminRole(roles: unknown): boolean {
  if (!Array.isArray(roles)) return false;
  return roles.some((entry) => {
    if (typeof entry === 'string') return entry.trim().toLowerCase() === 'admin';
    if (!isRecord(entry)) return false;
    if (entry.isEnabled === false) return false;
    return normalizeKey(entry.name) === 'admin';
  });
}

function readHeaderValue(headers: HeaderRecord, headerName: string): string {
  const lowerName = headerName.toLowerCase();
  if (headers instanceof Headers) {
    return asTrimmedString(headers.get(lowerName));
  }
  const matchedEntry = Object.entries(headers).find(([key]) => key.toLowerCase() === lowerName);
  if (!matchedEntry) return '';
  const value = matchedEntry[1];
  if (Array.isArray(value)) return asTrimmedString(value[0]);
  return asTrimmedString(value);
}

function extractBearerToken(headerValue: string): string {
  return headerValue.toLowerCase().startsWith('bearer ') ? headerValue.slice(7).trim() : '';
}

function parseOptionalJsonObject(value: unknown): Record<string, unknown> | null {
  if (isRecord(value)) return value;
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function collectIdentityKeys(identity: CasdoorVerifiedIdentity): string[] {
  const keys = new Set<string>();
  for (const candidate of [identity.sub, identity.userId, identity.username]) {
    const normalized = normalizeKey(candidate);
    if (normalized) keys.add(normalized);
  }
  return [...keys];
}

function extractOAuthErrorMessage(payload: Record<string, unknown>, status: number): string {
  const candidates = [payload.error_description, payload.error, payload.msg, payload.message];
  const found = candidates.map(asTrimmedString).find(Boolean);
  return found || `Casdoor OAuth request failed with status ${status}`;
}

export function resolveCasdoorConfigFromEnv(env: NodeJS.ProcessEnv = process.env): ResolvedCasdoorEnv {
  const endpoint = normalizeEndpoint(env.ZTERM_CASDOOR_ENDPOINT);
  const rawMode = normalizeKey(env.ZTERM_AUTH_MODE);
  const mode: CasdoorAuthMode = AUTH_MODE_LOOKUP[rawMode] ?? (endpoint ? 'casdoor' : 'local');
  if (mode === 'local' || !endpoint) {
    return { mode, config: null };
  }
  const redirectUri = asTrimmedString(env.ZTERM_CASDOOR_REDIRECT_URI);
  const webhookSecret = asTrimmedString(env.ZTERM_CASDOOR_WEBHOOK_SECRET);
  return {
    mode: 'casdoor',
    config: {
      endpoint,
      organization: asTrimmedString(env.ZTERM_CASDOOR_ORG) || DEFAULT_CASDOOR_ORG,
      clientId: asTrimmedString(env.ZTERM_CASDOOR_CLIENT_ID),
      clientSecret: asTrimmedString(env.ZTERM_CASDOOR_CLIENT_SECRET),
      ...(redirectUri ? { redirectUri } : {}),
      ...(webhookSecret ? { webhookSecret } : {}),
      jwksCacheTtlMs: parsePositiveInt(env.ZTERM_CASDOOR_JWKS_TTL_MS, DEFAULT_CASDOOR_JWKS_TTL_MS),
    },
  };
}

export interface CasdoorVerifierOptions {
  fetchFn?: typeof fetch;
  clockSkewSeconds?: number;
  unknownKidCooldownMs?: number;
  nowSec?: () => number;
  nowMs?: () => number;
}

function defaultNowSec(): number {
  return Math.floor(Date.now() / 1000);
}

function defaultNowMs(): number {
  return Date.now();
}

export class CasdoorTokenVerifier {
  private readonly endpoint: string;
  private readonly jwksCacheTtlMs: number;
  private readonly clockSkewSeconds: number;
  private readonly unknownKidCooldownMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly nowSec: () => number;
  private readonly nowMs: () => number;

  private jwksEntries: CachedJwkEntry[] = [];
  private jwksByKid = new Map<string, CachedJwkEntry>();
  private lastFetchedAtMs = 0;
  private lastUnknownKidRefreshAtMs = 0;
  private inFlightRefresh: Promise<void> | null = null;

  private readonly disabledUsers = new Set<string>();
  private readonly userRevokedAfter = new Map<string, number>();
  private readonly revokedTokens = new Map<string, number>();

  public constructor(config: CasdoorConfig, options: CasdoorVerifierOptions = {}) {
    this.endpoint = normalizeEndpoint(config.endpoint);
    if (!this.endpoint) {
      throw new CasdoorAuthError('config_error', 'Casdoor endpoint is required', 500);
    }
    this.jwksCacheTtlMs = config.jwksCacheTtlMs ?? DEFAULT_CASDOOR_JWKS_TTL_MS;
    this.clockSkewSeconds = options.clockSkewSeconds ?? DEFAULT_CASDOOR_CLOCK_SKEW_SECONDS;
    this.unknownKidCooldownMs = options.unknownKidCooldownMs ?? DEFAULT_CASDOOR_UNKNOWN_KID_COOLDOWN_MS;
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
    this.nowSec = options.nowSec ?? defaultNowSec;
    this.nowMs = options.nowMs ?? defaultNowMs;
  }

  public async refreshJwks(): Promise<void> {
    if (this.inFlightRefresh) return this.inFlightRefresh;
    this.inFlightRefresh = this.loadJwksFromUpstream().finally(() => {
      this.inFlightRefresh = null;
    });
    return this.inFlightRefresh;
  }

  private async loadJwksFromUpstream(): Promise<void> {
    const jwksUrl = `${this.endpoint}/.well-known/jwks`;
    let response: Response;
    try {
      response = await this.fetchFn(jwksUrl, {
        method: 'GET',
        headers: { Accept: 'application/json' },
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new CasdoorAuthError('jwks_fetch_failed', `Failed to fetch Casdoor JWKS: ${detail}`, 502);
    }
    if (!response.ok) {
      throw new CasdoorAuthError('jwks_fetch_failed', `Casdoor JWKS returned HTTP ${response.status}`, 502);
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new CasdoorAuthError('jwks_fetch_failed', 'Casdoor JWKS response is not valid JSON', 502);
    }
    if (!isRecord(payload) || !Array.isArray(payload.keys)) {
      throw new CasdoorAuthError('jwks_fetch_failed', 'Casdoor JWKS payload missing keys array', 502);
    }
    const entries: CachedJwkEntry[] = [];
    const byKid = new Map<string, CachedJwkEntry>();
    for (const rawKey of payload.keys) {
      if (!isRecord(rawKey) || typeof rawKey.kty !== 'string') continue;
      const jwk = rawKey as unknown as JsonWebKey;
      try {
        const keyObject = createPublicKey({ key: jwk, format: 'jwk' });
        const kid = asTrimmedString(rawKey.kid) || undefined;
        const entry: CachedJwkEntry = { kid, jwk, keyObject };
        entries.push(entry);
        if (kid) byKid.set(kid, entry);
      } catch {
        // Ignore malformed/unsupported individual keys in the JWKS set.
      }
    }
    this.jwksEntries = entries;
    this.jwksByKid = byKid;
    this.lastFetchedAtMs = this.nowMs();
  }

  private isCacheStale(): boolean {
    return this.jwksEntries.length === 0 || this.nowMs() - this.lastFetchedAtMs >= this.jwksCacheTtlMs;
  }

  private async resolveCandidateKeys(kid: string | undefined, alg: string, spec: AlgSpec): Promise<CachedJwkEntry[]> {
    if (this.isCacheStale()) {
      await this.refreshJwks();
    }
    if (kid) {
      let entry = this.jwksByKid.get(kid);
      if (!entry) {
        const now = this.nowMs();
        const cooldownElapsed = this.lastUnknownKidRefreshAtMs === 0 || now - this.lastUnknownKidRefreshAtMs >= this.unknownKidCooldownMs;
        if (cooldownElapsed) {
          this.lastUnknownKidRefreshAtMs = now;
          await this.refreshJwks();
          entry = this.jwksByKid.get(kid);
        }
      }
      if (!entry) {
        throw new CasdoorAuthError('unknown_kid', `Unknown JWT key id: ${kid}`, 401);
      }
      if (!isJwkCompatibleWithAlg(entry.jwk, alg, spec)) {
        throw new CasdoorAuthError('invalid_signature', `JWK ${kid} is incompatible with ${alg}`, 401);
      }
      return [entry];
    }
    const compatible = this.jwksEntries.filter((entry) => isJwkCompatibleWithAlg(entry.jwk, alg, spec));
    if (compatible.length === 0) {
      throw new CasdoorAuthError('unknown_kid', `No compatible JWK found for ${alg}`, 401);
    }
    return compatible;
  }

  private verifySignature(signingInput: string, signature: Buffer, candidates: CachedJwkEntry[], spec: AlgSpec): boolean {
    if (spec.expectedSigBytes !== undefined && signature.length !== spec.expectedSigBytes) {
      return false;
    }
    const data = Buffer.from(signingInput, 'utf-8');
    return candidates.some((entry) => {
      const keyInput = spec.dsaEncoding
        ? { key: entry.keyObject, dsaEncoding: spec.dsaEncoding }
        : entry.keyObject;
      try {
        return verify('sha256', data, keyInput, signature);
      } catch {
        return false;
      }
    });
  }

  public async verifyToken(token: string, options: { nowSec?: number } = {}): Promise<CasdoorVerifiedIdentity> {
    const trimmed = asTrimmedString(token);
    const parts = trimmed.split('.');
    if (parts.length !== 3 || parts.some((part) => !part)) {
      throw new CasdoorAuthError('invalid_token', 'JWT must have 3 non-empty segments', 401);
    }
    const [headerSeg, payloadSeg, signatureSeg] = parts;
    const header = decodeJsonSegment(headerSeg, 'header');
    const alg = asTrimmedString(header.alg);
    const spec = SUPPORTED_JWT_ALGS[alg];
    if (!spec) {
      throw new CasdoorAuthError('unsupported_algorithm', `Unsupported JWT algorithm: ${alg || '(missing)'}`, 401);
    }
    const kid = asTrimmedString(header.kid) || undefined;
    const candidates = await this.resolveCandidateKeys(kid, alg, spec);
    const signature = decodeBase64Url(signatureSeg);
    const signingInput = `${headerSeg}.${payloadSeg}`;
    if (!this.verifySignature(signingInput, signature, candidates, spec)) {
      throw new CasdoorAuthError('invalid_signature', 'JWT signature verification failed', 401);
    }

    const claims = decodeJsonSegment(payloadSeg, 'payload');
    const currentNowSec = options.nowSec ?? this.nowSec();
    if (typeof claims.exp !== 'number' || !Number.isFinite(claims.exp)) {
      throw new CasdoorAuthError('invalid_token', 'JWT exp claim is required and must be numeric', 401);
    }
    if (currentNowSec >= claims.exp + this.clockSkewSeconds) {
      throw new CasdoorAuthError('token_expired', 'JWT has expired', 401);
    }
    if (claims.nbf !== undefined) {
      if (typeof claims.nbf !== 'number' || !Number.isFinite(claims.nbf)) {
        throw new CasdoorAuthError('invalid_token', 'JWT nbf claim must be numeric', 401);
      }
      if (currentNowSec + this.clockSkewSeconds < claims.nbf) {
        throw new CasdoorAuthError('token_not_yet_valid', 'JWT is not yet valid', 401);
      }
    }
    if (claims.isForbidden === true) {
      throw new CasdoorAuthError('user_forbidden', 'User account is forbidden', 403);
    }
    if (claims.isDeleted === true) {
      throw new CasdoorAuthError('user_deleted', 'User account is deleted', 403);
    }

    const sub = asTrimmedString(claims.sub) || asTrimmedString(claims.id) || asTrimmedString(claims.name);
    if (!sub) {
      throw new CasdoorAuthError('invalid_token', 'JWT missing subject identifier', 401);
    }
    const isAdmin = claims.isAdmin === true || hasAdminRole(claims.roles);
    const identity: CasdoorVerifiedIdentity = {
      sub,
      userId: asTrimmedString(claims.id) || sub,
      username: asTrimmedString(claims.name) || asTrimmedString(claims.preferred_username) || sub,
      email: asTrimmedString(claims.email),
      role: isAdmin ? 'admin' : 'user',
      isAdmin,
      isForbidden: claims.isForbidden === true,
      exp: claims.exp,
      ...(typeof claims.iat === 'number' && Number.isFinite(claims.iat) ? { iat: claims.iat } : {}),
      ...(asTrimmedString(claims.jti) ? { jti: asTrimmedString(claims.jti) } : {}),
      raw: claims,
    };
    IDENTITY_TOKEN_DIGESTS.set(identity, sha256Hex(trimmed));
    return identity;
  }

  public markUserDisabled(userKey: string, disabled: boolean): void {
    const normalized = normalizeKey(userKey);
    if (!normalized) return;
    if (disabled) {
      this.disabledUsers.add(normalized);
      return;
    }
    this.disabledUsers.delete(normalized);
  }

  public markUserRevokedAfter(userKey: string, epochSec: number): void {
    const normalized = normalizeKey(userKey);
    if (!normalized || !Number.isFinite(epochSec)) return;
    const existing = this.userRevokedAfter.get(normalized);
    if (existing === undefined || epochSec > existing) {
      this.userRevokedAfter.set(normalized, Math.floor(epochSec));
    }
  }

  public markTokenRevoked(tokenOrJti: string, expSec: number): void {
    const trimmed = asTrimmedString(tokenOrJti);
    if (!trimmed || !Number.isFinite(expSec)) return;
    this.pruneExpiredRevokedTokens(this.nowSec());
    const storedKey = trimmed.split('.').length === 3 ? sha256Hex(trimmed) : trimmed;
    this.revokedTokens.set(storedKey, Math.floor(expSec));
  }

  private pruneExpiredRevokedTokens(currentNowSec: number): void {
    for (const [key, expSec] of this.revokedTokens.entries()) {
      if (expSec <= currentNowSec) {
        this.revokedTokens.delete(key);
      }
    }
  }

  public isIdentityAllowed(identity: CasdoorVerifiedIdentity, nowSec?: number): CasdoorIdentityCheckResult {
    const currentNowSec = nowSec ?? this.nowSec();
    this.pruneExpiredRevokedTokens(currentNowSec);
    if (currentNowSec >= identity.exp + this.clockSkewSeconds) {
      return { allowed: false, reason: 'expired' };
    }
    const keys = collectIdentityKeys(identity);
    if (identity.isForbidden || keys.some((key) => this.disabledUsers.has(key))) {
      return { allowed: false, reason: 'disabled' };
    }
    const tokenDigest = IDENTITY_TOKEN_DIGESTS.get(identity);
    if ((identity.jti && this.revokedTokens.has(identity.jti)) || (tokenDigest && this.revokedTokens.has(tokenDigest))) {
      return { allowed: false, reason: 'token_revoked' };
    }
    const issuedAt = identity.iat ?? 0;
    const isRevoked = keys.some((key) => {
      const revokedAfter = this.userRevokedAfter.get(key);
      return revokedAfter !== undefined && issuedAt <= revokedAfter;
    });
    if (isRevoked) {
      return { allowed: false, reason: 'revoked' };
    }
    return { allowed: true };
  }
}

export interface CasdoorClientOptions {
  fetchFn?: typeof fetch;
}

export interface CasdoorAuthorizeUrlParams {
  state: string;
  codeChallenge: string;
  redirectUri?: string;
  scope?: string;
}

export interface CasdoorOidcExchangeParams {
  code: string;
  codeVerifier: string;
  redirectUri?: string;
}

export class CasdoorClient {
  private readonly endpoint: string;
  private readonly organization: string;
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly defaultRedirectUri: string;
  private readonly webhookSecret: string;
  private readonly fetchFn: typeof fetch;

  public constructor(config: CasdoorConfig, options: CasdoorClientOptions = {}) {
    this.endpoint = normalizeEndpoint(config.endpoint);
    if (!this.endpoint) {
      throw new CasdoorAuthError('config_error', 'Casdoor endpoint is required', 500);
    }
    this.organization = asTrimmedString(config.organization) || DEFAULT_CASDOOR_ORG;
    this.clientId = asTrimmedString(config.clientId);
    this.clientSecret = asTrimmedString(config.clientSecret);
    this.defaultRedirectUri = asTrimmedString(config.redirectUri);
    this.webhookSecret = asTrimmedString(config.webhookSecret);
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
  }

  public buildAuthorizeUrl(params: CasdoorAuthorizeUrlParams): string {
    const redirectUri = asTrimmedString(params.redirectUri) || this.defaultRedirectUri;
    if (!redirectUri) {
      throw new CasdoorAuthError('config_error', 'redirectUri is required for OIDC authorize URL', 500);
    }
    const url = new URL(`${this.endpoint}/login/oauth/authorize`);
    url.searchParams.set('client_id', this.clientId);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('scope', asTrimmedString(params.scope) || DEFAULT_CASDOOR_SCOPE);
    url.searchParams.set('state', params.state);
    url.searchParams.set('code_challenge', params.codeChallenge);
    url.searchParams.set('code_challenge_method', 'S256');
    return url.toString();
  }

  public buildSignupUrl(params: { redirectUri?: string } = {}): string {
    const url = new URL(`${this.endpoint}/signup/${encodeURIComponent(this.organization)}`);
    const redirectUri = asTrimmedString(params.redirectUri) || this.defaultRedirectUri;
    if (redirectUri) {
      url.searchParams.set('redirect_uri', redirectUri);
    }
    return url.toString();
  }

  private async requestToken(formParams: Record<string, string>): Promise<CasdoorTokenResponse> {
    const tokenUrl = `${this.endpoint}/api/login/oauth/access_token`;
    const body = new URLSearchParams({
      client_id: this.clientId,
      client_secret: this.clientSecret,
      ...formParams,
    });
    let response: Response;
    try {
      response = await this.fetchFn(tokenUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: body.toString(),
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new CasdoorAuthError('oauth_error', `Casdoor token request failed: ${detail}`, 502);
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new CasdoorAuthError('oauth_error', `Casdoor token endpoint returned non-JSON (HTTP ${response.status})`, 502);
    }
    if (!isRecord(payload)) {
      throw new CasdoorAuthError('oauth_error', 'Casdoor token response must be a JSON object', 502);
    }
    const accessToken = asTrimmedString(payload.access_token);
    if (!response.ok || payload.error || payload.status === 'error' || !accessToken) {
      const statusCode = response.status >= 400 && response.status < 500 ? response.status : 401;
      throw new CasdoorAuthError('oauth_error', extractOAuthErrorMessage(payload, response.status), statusCode);
    }
    const refreshToken = asTrimmedString(payload.refresh_token);
    const idToken = asTrimmedString(payload.id_token);
    const scope = asTrimmedString(payload.scope);
    return {
      accessToken,
      ...(refreshToken ? { refreshToken } : {}),
      ...(idToken ? { idToken } : {}),
      tokenType: asTrimmedString(payload.token_type) || 'Bearer',
      ...(typeof payload.expires_in === 'number' && Number.isFinite(payload.expires_in) ? { expiresIn: payload.expires_in } : {}),
      ...(scope ? { scope } : {}),
      raw: payload,
    };
  }

  public async loginWithPassword(username: string, password: string): Promise<CasdoorTokenResponse> {
    return this.requestToken({
      grant_type: 'password',
      username: asTrimmedString(username),
      password,
      scope: DEFAULT_CASDOOR_SCOPE,
    });
  }

  public async refreshAccessToken(refreshToken: string): Promise<CasdoorTokenResponse> {
    return this.requestToken({
      grant_type: 'refresh_token',
      refresh_token: asTrimmedString(refreshToken),
    });
  }

  public async exchangeOidcCode(params: CasdoorOidcExchangeParams): Promise<CasdoorTokenResponse> {
    const redirectUri = asTrimmedString(params.redirectUri) || this.defaultRedirectUri;
    if (!redirectUri) {
      throw new CasdoorAuthError('config_error', 'redirectUri is required for OIDC code exchange', 500);
    }
    return this.requestToken({
      grant_type: 'authorization_code',
      code: asTrimmedString(params.code),
      redirect_uri: redirectUri,
      code_verifier: asTrimmedString(params.codeVerifier),
    });
  }

  public async fetchUserInfo(accessToken: string): Promise<Record<string, unknown>> {
    const url = `${this.endpoint}/api/userinfo`;
    let response: Response;
    try {
      response = await this.fetchFn(url, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${asTrimmedString(accessToken)}`,
          Accept: 'application/json',
        },
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new CasdoorAuthError('oauth_error', `Casdoor userinfo request failed: ${detail}`, 502);
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new CasdoorAuthError('oauth_error', `Casdoor userinfo returned non-JSON (HTTP ${response.status})`, 502);
    }
    if (!isRecord(payload) || !response.ok || payload.error || payload.status === 'error') {
      const statusCode = response.status >= 400 && response.status < 500 ? response.status : 502;
      throw new CasdoorAuthError('oauth_error', isRecord(payload) ? extractOAuthErrorMessage(payload, response.status) : 'Invalid userinfo payload', statusCode);
    }
    return payload;
  }

  public verifyWebhookSecret(headers: HeaderRecord): boolean {
    if (!this.webhookSecret) return false;
    const directSecret = readHeaderValue(headers, 'x-zterm-webhook-secret');
    const bearerSecret = extractBearerToken(readHeaderValue(headers, 'authorization'));
    const candidate = directSecret || bearerSecret;
    if (!candidate) return false;
    return constantTimeEquals(this.webhookSecret, candidate);
  }

  public parseWebhookEvent(body: unknown): CasdoorWebhookEvent {
    const payload = isRecord(body) ? body : {};
    const action = asTrimmedString(payload.action);
    const normalizedAction = action.toLowerCase();
    const extendedUser = parseOptionalJsonObject(payload.extendedUser);
    const objectUser = parseOptionalJsonObject(payload.object);
    const subjectSet = new Set<string>();
    const rawUserString = asTrimmedString(payload.user);
    if (rawUserString) subjectSet.add(rawUserString.toLowerCase());
    for (const source of [extendedUser, objectUser]) {
      if (!source) continue;
      for (const candidate of [source.id, source.sub, source.name, source.username]) {
        const key = normalizeKey(candidate);
        if (key) subjectSet.add(key);
      }
    }
    const isForbidden = extendedUser?.isForbidden === true || objectUser?.isForbidden === true;
    const hasExplicitUnforbidden = extendedUser?.isForbidden === false || objectUser?.isForbidden === false;
    const isDeleted = extendedUser?.isDeleted === true || objectUser?.isDeleted === true;

    let kind: CasdoorWebhookEventKind = WEBHOOK_ACTION_MAP[normalizedAction] ?? 'ignore';
    if (normalizedAction === 'update-user') {
      kind = isDeleted ? 'delete' : isForbidden ? 'disable' : hasExplicitUnforbidden ? 'enable' : 'update';
    }
    return {
      kind,
      subjectKeys: [...subjectSet],
      isForbidden,
      isDeleted,
      action,
    };
  }
}
