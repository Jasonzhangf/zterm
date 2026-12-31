import { createPublicKey, verify, type JsonWebKey, type KeyObject } from 'node:crypto';
import { withBearerAuthHeaders } from '@zterm/shared';
import {
  classifyCasdoorWebhookEvent,
  decideCasdoorEnvMode,
  decideIdentityAllowed,
  decideJwksRefreshAction,
  decideTokenValidation,
  isJwkCompatibleWithAlg,
  resolveJwtAlgSpec,
  type AlgSpec,
  type CasdoorAuthErrorCode,
  type CasdoorAuthMode,
  type CasdoorIdentityAllowResult as CasdoorIdentityCheckResult,
  type CasdoorIdentityRejectionReason,
  type CasdoorJwksRefreshAction,
  type CasdoorRole,
  type CasdoorWebhookEventKind,
  type HeaderRecord,
} from './casdoor-auth-policy';
import {
  asTrimmedString,
  assertCondition,
  claimAudienceMatches,
  collectIdentityKeys,
  constantTimeEquals,
  extractBearerToken,
  extractOAuthErrorMessage,
  failWith,
  hasAdminRole,
  isRecord,
  normalizeEndpoint,
  normalizeKey,
  parseOptionalJsonObject,
  parsePositiveInt,
  readHeaderValue,
  requireValue,
  sha256Hex,
  toPublicJsonWebKey,
} from './casdoor-auth-helpers';

export type {
  CasdoorAuthErrorCode,
  CasdoorAuthMode,
  CasdoorIdentityCheckResult,
  CasdoorIdentityRejectionReason,
  CasdoorRole,
  CasdoorWebhookEventKind,
};

export interface CasdoorConfig {
  endpoint: string;
  organization: string;
  clientId: string;
  clientSecret: string;
  redirectUri?: string;
  webhookSecret?: string;
  issuer?: string;
  audience?: string;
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

export interface CasdoorTokenResponse {
  accessToken: string;
  refreshToken?: string;
  idToken?: string;
  tokenType: string;
  expiresIn?: number;
  scope?: string;
  raw: Record<string, unknown>;
}

export interface CasdoorWebhookEvent {
  kind: CasdoorWebhookEventKind;
  subjectKeys: string[];
  isForbidden: boolean;
  isDeleted: boolean;
  action: string;
}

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

const IDENTITY_TOKEN_DIGESTS = new WeakMap<CasdoorVerifiedIdentity, string>();

interface CachedJwkEntry {
  kid?: string;
  jwk: JsonWebKey;
  keyObject: KeyObject;
}

function decodeBase64Url(segment: string): Buffer {
  assertCondition(
    Boolean(segment) && /^[A-Za-z0-9_-]+$/.test(segment),
    () => new CasdoorAuthError('invalid_token', 'Malformed base64url JWT segment', 401),
  );
  const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
  const paddingLength = (4 - (normalized.length % 4)) % 4;
  return Buffer.from(normalized + '='.repeat(paddingLength), 'base64');
}

function decodeJsonSegment(segment: string, label: string): Record<string, unknown> {
  const raw = decodeBase64Url(segment).toString('utf-8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return failWith(new CasdoorAuthError('invalid_token', `JWT ${label} is not valid JSON`, 401));
  }
  assertCondition(isRecord(parsed), () => new CasdoorAuthError('invalid_token', `JWT ${label} must be a JSON object`, 401));
  return parsed as Record<string, unknown>;
}

function parseJwkEntry(rawKey: unknown): CachedJwkEntry | null {
  if (!isRecord(rawKey)) return null;
  const jwk = toPublicJsonWebKey(rawKey);
  if (!jwk) return null;
  try {
    const keyObject = createPublicKey({ key: jwk, format: 'jwk' });
    const kid = asTrimmedString(rawKey.kid) || undefined;
    return { kid, jwk, keyObject };
  } catch {
    return null;
  }
}

export function resolveCasdoorConfigFromEnv(env: NodeJS.ProcessEnv = process.env): ResolvedCasdoorEnv {
  const endpoint = normalizeEndpoint(env.ZTERM_CASDOOR_ENDPOINT);
  const rawMode = normalizeKey(env.ZTERM_AUTH_MODE);
  const decision = decideCasdoorEnvMode({ rawMode, hasEndpoint: Boolean(endpoint) });
  const redirectUri = asTrimmedString(env.ZTERM_CASDOOR_REDIRECT_URI);
  const webhookSecret = asTrimmedString(env.ZTERM_CASDOOR_WEBHOOK_SECRET);
  const issuer = normalizeEndpoint(env.ZTERM_CASDOOR_ISSUER);
  const audience = asTrimmedString(env.ZTERM_CASDOOR_AUDIENCE);
  return decision.useConfig
    ? {
      mode: decision.mode,
      config: {
        endpoint,
        organization: asTrimmedString(env.ZTERM_CASDOOR_ORG) || DEFAULT_CASDOOR_ORG,
        clientId: asTrimmedString(env.ZTERM_CASDOOR_CLIENT_ID),
        clientSecret: asTrimmedString(env.ZTERM_CASDOOR_CLIENT_SECRET),
        ...(redirectUri ? { redirectUri } : {}),
        ...(webhookSecret ? { webhookSecret } : {}),
        ...(issuer ? { issuer } : {}),
        ...(audience ? { audience } : {}),
        jwksCacheTtlMs: parsePositiveInt(env.ZTERM_CASDOOR_JWKS_TTL_MS, DEFAULT_CASDOOR_JWKS_TTL_MS),
      },
    }
    : { mode: decision.mode, config: null };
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

  private readonly expectedIssuer: string;
  private readonly expectedAudience: string;

  public constructor(config: CasdoorConfig, options: CasdoorVerifierOptions = {}) {
    this.endpoint = normalizeEndpoint(config.endpoint);
    assertCondition(Boolean(this.endpoint), () => new CasdoorAuthError('config_error', 'Casdoor endpoint is required', 500));
    this.expectedIssuer = normalizeEndpoint(config.issuer || this.endpoint);
    this.expectedAudience = asTrimmedString(config.audience || config.clientId);
    this.jwksCacheTtlMs = config.jwksCacheTtlMs ?? DEFAULT_CASDOOR_JWKS_TTL_MS;
    this.clockSkewSeconds = options.clockSkewSeconds ?? DEFAULT_CASDOOR_CLOCK_SKEW_SECONDS;
    this.unknownKidCooldownMs = options.unknownKidCooldownMs ?? DEFAULT_CASDOOR_UNKNOWN_KID_COOLDOWN_MS;
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
    this.nowSec = options.nowSec ?? defaultNowSec;
    this.nowMs = options.nowMs ?? defaultNowMs;
  }

  public async refreshJwks(): Promise<void> {
    this.inFlightRefresh = this.inFlightRefresh ?? this.loadJwksFromUpstream().finally(() => {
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
      return failWith(new CasdoorAuthError('jwks_fetch_failed', `Failed to fetch Casdoor JWKS: ${detail}`, 502));
    }
    assertCondition(response.ok, () => new CasdoorAuthError('jwks_fetch_failed', `Casdoor JWKS returned HTTP ${response.status}`, 502));
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      return failWith(new CasdoorAuthError('jwks_fetch_failed', 'Casdoor JWKS response is not valid JSON', 502));
    }
    assertCondition(
      isRecord(payload) && Array.isArray(payload.keys),
      () => new CasdoorAuthError('jwks_fetch_failed', 'Casdoor JWKS payload missing keys array', 502),
    );
    const entries = ((payload as Record<string, unknown>).keys as unknown[])
      .map(parseJwkEntry)
      .filter((entry): entry is CachedJwkEntry => entry !== null);
    const byKid = new Map<string, CachedJwkEntry>(
      entries
        .filter((entry): entry is CachedJwkEntry & { kid: string } => Boolean(entry.kid))
        .map((entry) => [entry.kid, entry]),
    );
    this.jwksEntries = entries;
    this.jwksByKid = byKid;
    this.lastFetchedAtMs = this.nowMs();
  }

  private isCacheStale(): boolean {
    return this.jwksEntries.length === 0 || this.nowMs() - this.lastFetchedAtMs >= this.jwksCacheTtlMs;
  }

  private async resolveCandidateKeys(kid: string | undefined, alg: string, spec: AlgSpec): Promise<CachedJwkEntry[]> {
    const stale = this.isCacheStale();
    const initialAction: CasdoorJwksRefreshAction = decideJwksRefreshAction({
      isStale: stale,
      hasKid: Boolean(kid),
      kidFound: Boolean(kid && this.jwksByKid.has(kid)),
      cooldownElapsed: false,
    });
    const refreshStale = initialAction === 'REFRESH_STALE';
    await (refreshStale ? this.refreshJwks() : Promise.resolve());

    const selectWithoutKid = (): CachedJwkEntry[] => {
      const compatible = this.jwksEntries.filter((entry) => isJwkCompatibleWithAlg(entry.jwk, alg, spec));
      assertCondition(compatible.length > 0, () => new CasdoorAuthError('unknown_kid', 'No compatible JWK found for ' + alg, 401));
      return compatible;
    };

    const selectWithKid = async (keyId: string): Promise<CachedJwkEntry[]> => {
      const now = this.nowMs();
      const cooldownElapsed = this.lastUnknownKidRefreshAtMs === 0 || now - this.lastUnknownKidRefreshAtMs >= this.unknownKidCooldownMs;
      const action = decideJwksRefreshAction({
        isStale: false,
        hasKid: true,
        kidFound: this.jwksByKid.has(keyId),
        cooldownElapsed,
      });
      const maybeRefresh = async (): Promise<void> => {
        this.lastUnknownKidRefreshAtMs = now;
        await this.refreshJwks();
      };
      await (action === 'REFRESH_UNKNOWN_KID' ? maybeRefresh() : Promise.resolve());
      const entry = requireValue(
        this.jwksByKid.get(keyId),
        () => new CasdoorAuthError('unknown_kid', `Unknown JWT key id: ${keyId}`, 401),
      );
      assertCondition(
        isJwkCompatibleWithAlg(entry.jwk, alg, spec),
        () => new CasdoorAuthError('invalid_signature', `JWK ${keyId} is incompatible with ${alg}`, 401),
      );
      return [entry];
    };

    return kid ? selectWithKid(kid) : selectWithoutKid();
  }

  private verifySignature(signingInput: string, signature: Buffer, candidates: CachedJwkEntry[], spec: AlgSpec): boolean {
    const lengthOk = spec.expectedSigBytes === undefined || signature.length === spec.expectedSigBytes;
    const data = Buffer.from(signingInput, 'utf-8');
    return lengthOk && candidates.some((entry) => {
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
    assertCondition(
      parts.length === 3 && parts.every(Boolean),
      () => new CasdoorAuthError('invalid_token', 'JWT must have 3 non-empty segments', 401),
    );
    const [headerSeg, payloadSeg, signatureSeg] = parts;
    const header = decodeJsonSegment(headerSeg, 'header');
    const alg = asTrimmedString(header.alg);
    const spec = requireValue(
      resolveJwtAlgSpec(alg),
      () => new CasdoorAuthError('unsupported_algorithm', `Unsupported JWT algorithm: ${alg || '(missing)'}`, 401),
    );
    const kid = asTrimmedString(header.kid) || undefined;
    const candidates = await this.resolveCandidateKeys(kid, alg, spec);
    const signature = decodeBase64Url(signatureSeg);
    const signingInput = `${headerSeg}.${payloadSeg}`;
    assertCondition(
      this.verifySignature(signingInput, signature, candidates, spec),
      () => new CasdoorAuthError('invalid_signature', 'JWT signature verification failed', 401),
    );

    const claims = decodeJsonSegment(payloadSeg, 'payload');
    const currentNowSec = options.nowSec ?? this.nowSec();
    const hasNumericExp = typeof claims.exp === 'number' && Number.isFinite(claims.exp);
    const hasNbf = claims.nbf !== undefined;
    const hasNumericNbf = typeof claims.nbf === 'number' && Number.isFinite(claims.nbf);
    const sub = asTrimmedString(claims.sub) || asTrimmedString(claims.id) || asTrimmedString(claims.name);
    const iss = asTrimmedString(claims.iss);
    const hasIss = iss.length > 0;
    const hasAud = claims.aud !== undefined && claims.aud !== null;
    const validation = decideTokenValidation({
      hasNumericExp,
      isExpired: hasNumericExp && currentNowSec >= (claims.exp as number) + this.clockSkewSeconds,
      hasNbf,
      hasNumericNbf,
      isNotYetValid: hasNumericNbf && currentNowSec + this.clockSkewSeconds < (claims.nbf as number),
      hasIss,
      issMatches: hasIss && iss === this.expectedIssuer,
      hasAud,
      audMatches: claimAudienceMatches(claims.aud, this.expectedAudience),
      isForbidden: claims.isForbidden === true,
      isDeleted: claims.isDeleted === true,
      hasSub: Boolean(sub),
    });
    assertCondition(
      validation.ok,
      () => {
        const err = validation as { ok: false; code: CasdoorAuthErrorCode; message: string; statusCode: number };
        return new CasdoorAuthError(err.code, err.message, err.statusCode);
      },
    );

    const isAdmin = hasAdminRole(claims.roles);
    const identity: CasdoorVerifiedIdentity = {
      sub,
      userId: asTrimmedString(claims.id) || sub,
      username: asTrimmedString(claims.name) || asTrimmedString(claims.preferred_username) || sub,
      email: asTrimmedString(claims.email),
      role: isAdmin ? 'admin' : 'user',
      isAdmin,
      isForbidden: claims.isForbidden === true,
      exp: claims.exp as number,
      ...(typeof claims.iat === 'number' && Number.isFinite(claims.iat) ? { iat: claims.iat } : {}),
      ...(asTrimmedString(claims.jti) ? { jti: asTrimmedString(claims.jti) } : {}),
      raw: claims,
    };
    IDENTITY_TOKEN_DIGESTS.set(identity, sha256Hex(trimmed));
    return identity;
  }

  public markUserDisabled(userKey: string, disabled: boolean): void {
    const normalized = normalizeKey(userKey);
    void (normalized && (disabled ? this.disabledUsers.add(normalized) : this.disabledUsers.delete(normalized)));
  }

  public markUserRevokedAfter(userKey: string, epochSec: number): void {
    const normalized = normalizeKey(userKey);
    const existing = normalized ? this.userRevokedAfter.get(normalized) : undefined;
    const shouldUpdate = Boolean(normalized) && Number.isFinite(epochSec) && (existing === undefined || epochSec > existing);
    void (shouldUpdate && this.userRevokedAfter.set(normalized, Math.floor(epochSec)));
  }

  public markTokenRevoked(tokenOrJti: string, expSec: number): void {
    const trimmed = asTrimmedString(tokenOrJti);
    const valid = Boolean(trimmed) && Number.isFinite(expSec);
    void (valid && this.pruneExpiredRevokedTokens(this.nowSec()));
    const storedKey = trimmed.split('.').length === 3 ? sha256Hex(trimmed) : trimmed;
    void (valid && this.revokedTokens.set(storedKey, Math.floor(expSec)));
  }

  private pruneExpiredRevokedTokens(currentNowSec: number): void {
    Array.from(this.revokedTokens.entries())
      .filter(([, expSec]) => expSec <= currentNowSec)
      .forEach(([key]) => this.revokedTokens.delete(key));
  }

  public isIdentityAllowed(identity: CasdoorVerifiedIdentity, nowSec?: number): CasdoorIdentityCheckResult {
    const currentNowSec = nowSec ?? this.nowSec();
    this.pruneExpiredRevokedTokens(currentNowSec);
    const keys = collectIdentityKeys([identity.sub, identity.userId, identity.username]);
    const tokenDigest = IDENTITY_TOKEN_DIGESTS.get(identity);
    const issuedAt = identity.iat ?? 0;
    const isUserRevoked = keys.some((key) => {
      const revokedAfter = this.userRevokedAfter.get(key);
      return revokedAfter !== undefined && issuedAt <= revokedAfter;
    });
    return decideIdentityAllowed({
      isExpired: currentNowSec >= identity.exp + this.clockSkewSeconds,
      isDisabled: identity.isForbidden || keys.some((key) => this.disabledUsers.has(key)),
      isTokenRevoked: Boolean((identity.jti && this.revokedTokens.has(identity.jti)) || (tokenDigest && this.revokedTokens.has(tokenDigest))),
      isUserRevoked,
    });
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
    assertCondition(Boolean(this.endpoint), () => new CasdoorAuthError('config_error', 'Casdoor endpoint is required', 500));
    this.organization = asTrimmedString(config.organization) || DEFAULT_CASDOOR_ORG;
    this.clientId = asTrimmedString(config.clientId);
    this.clientSecret = asTrimmedString(config.clientSecret);
    this.defaultRedirectUri = asTrimmedString(config.redirectUri);
    this.webhookSecret = asTrimmedString(config.webhookSecret);
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
  }

  public buildAuthorizeUrl(params: CasdoorAuthorizeUrlParams): string {
    const redirectUri = asTrimmedString(params.redirectUri) || this.defaultRedirectUri;
    assertCondition(Boolean(redirectUri), () => new CasdoorAuthError('config_error', 'redirectUri is required for OIDC authorize URL', 500));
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
    void (redirectUri && url.searchParams.set('redirect_uri', redirectUri));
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
      return failWith(new CasdoorAuthError('oauth_error', `Casdoor token request failed: ${detail}`, 502));
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      return failWith(new CasdoorAuthError('oauth_error', `Casdoor token endpoint returned non-JSON (HTTP ${response.status})`, 502));
    }
    assertCondition(isRecord(payload), () => new CasdoorAuthError('oauth_error', 'Casdoor token response must be a JSON object', 502));
    const record = payload as Record<string, unknown>;
    const accessToken = asTrimmedString(record.access_token);
    const failed = !response.ok || Boolean(record.error) || record.status === 'error' || !accessToken;
    const statusCode = response.status >= 400 && response.status < 500 ? response.status : 401;
    assertCondition(!failed, () => new CasdoorAuthError('oauth_error', extractOAuthErrorMessage(record, response.status), statusCode));
    const refreshToken = asTrimmedString(record.refresh_token);
    const idToken = asTrimmedString(record.id_token);
    const scope = asTrimmedString(record.scope);
    return {
      accessToken,
      ...(refreshToken ? { refreshToken } : {}),
      ...(idToken ? { idToken } : {}),
      tokenType: asTrimmedString(record.token_type) || 'Bearer',
      ...(typeof record.expires_in === 'number' && Number.isFinite(record.expires_in) ? { expiresIn: record.expires_in } : {}),
      ...(scope ? { scope } : {}),
      raw: record,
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
    assertCondition(Boolean(redirectUri), () => new CasdoorAuthError('config_error', 'redirectUri is required for OIDC code exchange', 500));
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
        headers: withBearerAuthHeaders('relay_access', asTrimmedString(accessToken), {
          Accept: 'application/json',
        }),
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return failWith(new CasdoorAuthError('oauth_error', `Casdoor userinfo request failed: ${detail}`, 502));
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      return failWith(new CasdoorAuthError('oauth_error', `Casdoor userinfo returned non-JSON (HTTP ${response.status})`, 502));
    }
    const invalid = !isRecord(payload) || !response.ok || Boolean(payload.error) || payload.status === 'error';
    const statusCode = response.status >= 400 && response.status < 500 ? response.status : 502;
    assertCondition(
      !invalid,
      () => new CasdoorAuthError('oauth_error', isRecord(payload) ? extractOAuthErrorMessage(payload, response.status) : 'Invalid userinfo payload', statusCode),
    );
    return payload as Record<string, unknown>;
  }

  public verifyWebhookSecret(headers: HeaderRecord): boolean {
    const candidate = readHeaderValue(headers, 'x-zterm-webhook-secret')
      || extractBearerToken(readHeaderValue(headers, 'authorization'));
    return Boolean(this.webhookSecret) && Boolean(candidate) && constantTimeEquals(this.webhookSecret, candidate);
  }

  public parseWebhookEvent(body: unknown): CasdoorWebhookEvent {
    const payload = isRecord(body) ? body : {};
    const action = asTrimmedString(payload.action);
    const normalizedAction = action.toLowerCase();
    const extendedUser = parseOptionalJsonObject(payload.extendedUser);
    const objectUser = parseOptionalJsonObject(payload.object);
    const sources = [extendedUser, objectUser].filter((s): s is Record<string, unknown> => s !== null);
    const subjectKeys = collectIdentityKeys([
      payload.user,
      ...sources.flatMap((source) => [source.id, source.sub, source.name, source.username]),
    ]);
    const isForbidden = extendedUser?.isForbidden === true || objectUser?.isForbidden === true;
    const hasExplicitUnforbidden = extendedUser?.isForbidden === false || objectUser?.isForbidden === false;
    const isDeleted = extendedUser?.isDeleted === true || objectUser?.isDeleted === true;
    const kind = classifyCasdoorWebhookEvent({
      normalizedAction,
      isDeleted,
      isForbidden,
      hasExplicitUnforbidden,
    });
    return { kind, subjectKeys, isForbidden, isDeleted, action };
  }
}
