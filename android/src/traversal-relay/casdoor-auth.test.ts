import { generateKeyPairSync, sign, type JsonWebKey, type KeyObject } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  CasdoorAuthError,
  CasdoorClient,
  CasdoorTokenVerifier,
  DEFAULT_CASDOOR_JWKS_TTL_MS,
  DEFAULT_CASDOOR_ORG,
  resolveCasdoorConfigFromEnv,
  type CasdoorConfig,
} from './casdoor-auth';

interface TestKeyPair {
  kid: string;
  alg: 'RS256' | 'ES256';
  privateKey: KeyObject;
  publicJwk: JsonWebKey;
}

function makeRsaKey(kid: string): TestKeyPair {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = publicKey.export({ format: 'jwk' });
  return {
    kid,
    alg: 'RS256',
    privateKey,
    publicJwk: { ...jwk, kid, alg: 'RS256', use: 'sig' },
  };
}

function makeEcKey(kid: string): TestKeyPair {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = publicKey.export({ format: 'jwk' });
  return {
    kid,
    alg: 'ES256',
    privateKey,
    publicJwk: { ...jwk, kid, alg: 'ES256', use: 'sig' },
  };
}

function base64UrlJson(value: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(value), 'utf-8').toString('base64url');
}

function signJwt(
  keyPair: TestKeyPair,
  payload: Record<string, unknown>,
  headerOverrides: Record<string, unknown> = {},
): string {
  const header = { alg: keyPair.alg, typ: 'JWT', kid: keyPair.kid, ...headerOverrides };
  const headerSeg = base64UrlJson(header);
  const payloadSeg = base64UrlJson({
    iss: 'https://auth.example.test',
    aud: 'client-123',
    ...payload,
  });
  const signingInput = `${headerSeg}.${payloadSeg}`;
  const keyInput = keyPair.alg === 'ES256'
    ? { key: keyPair.privateKey, dsaEncoding: 'ieee-p1363' as const }
    : keyPair.privateKey;
  const sig = sign('sha256', Buffer.from(signingInput, 'utf-8'), keyInput);
  return `${signingInput}.${sig.toString('base64url')}`;
}

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeConfig(overrides: Partial<CasdoorConfig> = {}): CasdoorConfig {
  return {
    endpoint: 'https://auth.example.test',
    organization: 'zterm',
    clientId: 'client-123',
    clientSecret: 'secret-456',
    redirectUri: 'https://relay.example.test/relay/console',
    webhookSecret: 'whsec-super-secret',
    ...overrides,
  };
}

describe('resolveCasdoorConfigFromEnv', () => {
  it('defaults to local mode when endpoint is absent', () => {
    expect(resolveCasdoorConfigFromEnv({})).toEqual({ mode: 'local', config: null });
  });

  it('defaults to casdoor mode when endpoint is set and strips trailing slashes', () => {
    const resolved = resolveCasdoorConfigFromEnv({
      ZTERM_CASDOOR_ENDPOINT: 'https://auth.codewhisper.cc///',
      ZTERM_CASDOOR_CLIENT_ID: 'cid',
      ZTERM_CASDOOR_CLIENT_SECRET: 'csec',
      ZTERM_CASDOOR_REDIRECT_URI: 'https://relay.codewhisper.cc/relay/console',
      ZTERM_CASDOOR_WEBHOOK_SECRET: 'wh',
    });
    expect(resolved).toEqual({
      mode: 'casdoor',
      config: {
        endpoint: 'https://auth.codewhisper.cc',
        organization: DEFAULT_CASDOOR_ORG,
        clientId: 'cid',
        clientSecret: 'csec',
        redirectUri: 'https://relay.codewhisper.cc/relay/console',
        webhookSecret: 'wh',
        jwksCacheTtlMs: DEFAULT_CASDOOR_JWKS_TTL_MS,
      },
    });
  });

  it('respects explicit local override even when endpoint is configured', () => {
    const resolved = resolveCasdoorConfigFromEnv({
      ZTERM_AUTH_MODE: 'local',
      ZTERM_CASDOOR_ENDPOINT: 'https://auth.codewhisper.cc',
    });
    expect(resolved).toEqual({ mode: 'local', config: null });
  });

  it('stays in casdoor mode with null config if explicitly forced without endpoint', () => {
    expect(resolveCasdoorConfigFromEnv({ ZTERM_AUTH_MODE: 'casdoor' })).toEqual({
      mode: 'casdoor',
      config: null,
    });
  });

  it('parses custom organization and jwks TTL', () => {
    const resolved = resolveCasdoorConfigFromEnv({
      ZTERM_CASDOOR_ENDPOINT: 'https://auth.example.test',
      ZTERM_CASDOOR_ORG: 'acme',
      ZTERM_CASDOOR_JWKS_TTL_MS: '60000',
    });
    expect(resolved.config?.organization).toBe('acme');
    expect(resolved.config?.jwksCacheTtlMs).toBe(60_000);
  });
});

describe('CasdoorTokenVerifier', () => {
  const baseNowSec = 1_750_000_000;

  it('verifies valid RS256 JWT and extracts normalized identity with role mapping', async () => {
    const rsaKey = makeRsaKey('rsa-1');
    const fetchFn = vi.fn(async () => makeJsonResponse({ keys: [rsaKey.publicJwk] }));
    const verifier = new CasdoorTokenVerifier(makeConfig(), {
      fetchFn,
      nowSec: () => baseNowSec,
      nowMs: () => baseNowSec * 1000,
    });

    const token = signJwt(rsaKey, {
      sub: 'user-uuid-1',
      id: 'user-uuid-1',
      name: 'alice',
      email: 'alice@example.test',
      isAdmin: false,
      roles: [{ name: 'Admin', isEnabled: true }],
      isForbidden: false,
      iat: baseNowSec - 10,
      exp: baseNowSec + 3600,
      jti: 'jti-1',
    });

    const identity = await verifier.verifyToken(token);
    expect(identity.sub).toBe('user-uuid-1');
    expect(identity.userId).toBe('user-uuid-1');
    expect(identity.username).toBe('alice');
    expect(identity.email).toBe('alice@example.test');
    expect(identity.isAdmin).toBe(true);
    expect(identity.role).toBe('admin');
    expect(identity.jti).toBe('jti-1');
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('does not escalate hardcoded usernames without isAdmin or admin role', async () => {
    const rsaKey = makeRsaKey('rsa-no-esc');
    const verifier = new CasdoorTokenVerifier(makeConfig(), {
      fetchFn: vi.fn(async () => makeJsonResponse({ keys: [rsaKey.publicJwk] })),
      nowSec: () => baseNowSec,
    });
    const token = signJwt(rsaKey, {
      sub: 'u-jason',
      name: 'jason',
      owner: 'zterm',
      isAdmin: false,
      roles: [{ name: 'member' }, { name: 'admin', isEnabled: false }],
      exp: baseNowSec + 600,
    });
    const identity = await verifier.verifyToken(token);
    expect(identity.isAdmin).toBe(false);
    expect(identity.role).toBe('user');
  });

  it('verifies valid ES256 JWT using IEEE P1363 signature format', async () => {
    const ecKey = makeEcKey('ec-1');
    const verifier = new CasdoorTokenVerifier(makeConfig(), {
      fetchFn: vi.fn(async () => makeJsonResponse({ keys: [ecKey.publicJwk] })),
      nowSec: () => baseNowSec,
    });
    const token = signJwt(ecKey, {
      sub: 'ec-user',
      name: 'bob',
      email: 'bob@example.test',
      iat: baseNowSec - 5,
      exp: baseNowSec + 600,
    });
    const identity = await verifier.verifyToken(token);
    expect(identity.sub).toBe('ec-user');
    expect(identity.username).toBe('bob');
    expect(identity.role).toBe('user');
  });

  it('rejects expired, not-yet-valid, missing-exp, forbidden, deleted, and unsupported-alg tokens', async () => {
    const rsaKey = makeRsaKey('rsa-rules');
    const verifier = new CasdoorTokenVerifier(makeConfig(), {
      fetchFn: vi.fn(async () => makeJsonResponse({ keys: [rsaKey.publicJwk] })),
      nowSec: () => baseNowSec,
      clockSkewSeconds: 30,
    });

    const expired = signJwt(rsaKey, { sub: 'u1', exp: baseNowSec - 31 });
    await expect(verifier.verifyToken(expired)).rejects.toMatchObject({ code: 'token_expired' });

    const notYetValid = signJwt(rsaKey, { sub: 'u1', nbf: baseNowSec + 31, exp: baseNowSec + 600 });
    await expect(verifier.verifyToken(notYetValid)).rejects.toMatchObject({ code: 'token_not_yet_valid' });

    const missingExp = signJwt(rsaKey, { sub: 'u1' });
    await expect(verifier.verifyToken(missingExp)).rejects.toMatchObject({ code: 'invalid_token' });

    const forbidden = signJwt(rsaKey, { sub: 'u1', isForbidden: true, exp: baseNowSec + 600 });
    await expect(verifier.verifyToken(forbidden)).rejects.toMatchObject({ code: 'user_forbidden', statusCode: 403 });

    const deleted = signJwt(rsaKey, { sub: 'u1', isDeleted: true, exp: baseNowSec + 600 });
    await expect(verifier.verifyToken(deleted)).rejects.toMatchObject({ code: 'user_deleted', statusCode: 403 });

    const noneAlg = `${base64UrlJson({ alg: 'none', typ: 'JWT' })}.${base64UrlJson({ sub: 'u1', exp: baseNowSec + 600 })}.sig`;
    await expect(verifier.verifyToken(noneAlg)).rejects.toMatchObject({ code: 'unsupported_algorithm' });
  });

  it('validates iss and aud claims against endpoint and clientId', async () => {
    const rsaKey = makeRsaKey('rsa-iss-aud');
    const verifier = new CasdoorTokenVerifier(makeConfig(), {
      fetchFn: vi.fn(async () => makeJsonResponse({ keys: [rsaKey.publicJwk] })),
      nowSec: () => baseNowSec,
    });
    const valid = signJwt(rsaKey, { sub: 'u1', aud: ['other-client', 'client-123'], exp: baseNowSec + 600 });
    await expect(verifier.verifyToken(valid)).resolves.toMatchObject({ sub: 'u1' });
    const missingIss = signJwt(rsaKey, { sub: 'u1', iss: undefined, exp: baseNowSec + 600 });
    await expect(verifier.verifyToken(missingIss)).rejects.toMatchObject({ code: 'invalid_token', message: 'JWT iss claim is required' });
    const wrongIss = signJwt(rsaKey, { sub: 'u1', iss: 'https://evil.example.test', exp: baseNowSec + 600 });
    await expect(verifier.verifyToken(wrongIss)).rejects.toMatchObject({ code: 'invalid_token', message: 'JWT issuer is not allowed' });
    const missingAud = signJwt(rsaKey, { sub: 'u1', aud: undefined, exp: baseNowSec + 600 });
    await expect(verifier.verifyToken(missingAud)).rejects.toMatchObject({ code: 'invalid_token', message: 'JWT aud claim is required' });
    const wrongAud = signJwt(rsaKey, { sub: 'u1', aud: 'another-client', exp: baseNowSec + 600 });
    await expect(verifier.verifyToken(wrongAud)).rejects.toMatchObject({ code: 'invalid_token', message: 'JWT audience is not allowed' });
  });

  it('does not trust a client-asserted isAdmin claim without an enabled admin role', async () => {
    const rsaKey = makeRsaKey('rsa-admin-claim');
    const verifier = new CasdoorTokenVerifier(makeConfig(), {
      fetchFn: vi.fn(async () => makeJsonResponse({ keys: [rsaKey.publicJwk] })),
      nowSec: () => baseNowSec,
    });
    const token = signJwt(rsaKey, { sub: 'u-claim', isAdmin: true, roles: ['member'], exp: baseNowSec + 600 });
    const identity = await verifier.verifyToken(token);
    expect(identity.isAdmin).toBe(false);
    expect(identity.role).toBe('user');
  });

  it('rejects tampered signature and mismatched signing key', async () => {
    const rsaGood = makeRsaKey('rsa-kid');
    const rsaWrong = makeRsaKey('rsa-kid');
    const verifier = new CasdoorTokenVerifier(makeConfig(), {
      fetchFn: vi.fn(async () => makeJsonResponse({ keys: [rsaGood.publicJwk] })),
      nowSec: () => baseNowSec,
    });

    const wrongKeyToken = signJwt(rsaWrong, { sub: 'u1', exp: baseNowSec + 600 });
    await expect(verifier.verifyToken(wrongKeyToken)).rejects.toMatchObject({ code: 'invalid_signature' });

    const validToken = signJwt(rsaGood, { sub: 'u1', exp: baseNowSec + 600 });
    const [h, , s] = validToken.split('.');
    const tampered = `${h}.${base64UrlJson({ sub: 'admin', isAdmin: true, exp: baseNowSec + 600 })}.${s}`;
    await expect(verifier.verifyToken(tampered)).rejects.toMatchObject({ code: 'invalid_signature' });
  });

  it('refreshes JWKS once on unknown kid and enforces cooldown against DoS floods', async () => {
    const key1 = makeRsaKey('kid-1');
    const key2 = makeRsaKey('kid-2');
    let nowMs = 1_000_000;
    let activeKeys: JsonWebKey[] = [key1.publicJwk];
    const fetchFn = vi.fn(async () => makeJsonResponse({ keys: activeKeys }));

    const verifier = new CasdoorTokenVerifier(makeConfig({ jwksCacheTtlMs: 300_000 }), {
      fetchFn,
      nowSec: () => baseNowSec,
      nowMs: () => nowMs,
      unknownKidCooldownMs: 10_000,
    });

    const t1 = signJwt(key1, { sub: 'u1', exp: baseNowSec + 600 });
    await expect(verifier.verifyToken(t1)).resolves.toMatchObject({ sub: 'u1' });
    expect(fetchFn).toHaveBeenCalledTimes(1);

    // Unknown kid before rotation triggers 1 forced refresh, then cooldown blocks repeats.
    const unknownToken = signJwt(makeRsaKey('kid-unknown'), { sub: 'u1', exp: baseNowSec + 600 });
    await expect(verifier.verifyToken(unknownToken)).rejects.toMatchObject({ code: 'unknown_kid' });
    expect(fetchFn).toHaveBeenCalledTimes(2);

    nowMs += 5_000; // still inside 10s cooldown
    await expect(verifier.verifyToken(unknownToken)).rejects.toMatchObject({ code: 'unknown_kid' });
    expect(fetchFn).toHaveBeenCalledTimes(2);

    // Rotate key after cooldown expires -> refreshes and accepts kid-2.
    nowMs += 6_000;
    activeKeys = [key1.publicJwk, key2.publicJwk];
    const t2 = signJwt(key2, { sub: 'u2', exp: baseNowSec + 600 });
    await expect(verifier.verifyToken(t2)).resolves.toMatchObject({ sub: 'u2' });
    expect(fetchFn).toHaveBeenCalledTimes(3);
  });

  it('enforces in-memory disable, revoked-after epoch, and token revocation (jti + raw token)', async () => {
    const rsaKey = makeRsaKey('rsa-rev');
    const verifier = new CasdoorTokenVerifier(makeConfig(), {
      fetchFn: vi.fn(async () => makeJsonResponse({ keys: [rsaKey.publicJwk] })),
      nowSec: () => baseNowSec,
    });

    const tokenWithJti = signJwt(rsaKey, {
      sub: 'sub-1',
      id: 'uid-1',
      name: 'Alice',
      iat: baseNowSec - 100,
      exp: baseNowSec + 600,
      jti: 'jti-abc',
    });
    const id1 = await verifier.verifyToken(tokenWithJti);
    expect(verifier.isIdentityAllowed(id1)).toEqual({ allowed: true });

    verifier.markUserDisabled('alice', true);
    expect(verifier.isIdentityAllowed(id1)).toEqual({ allowed: false, reason: 'disabled' });
    verifier.markUserDisabled('ALICE', false);
    expect(verifier.isIdentityAllowed(id1)).toEqual({ allowed: true });

    verifier.markUserRevokedAfter('uid-1', baseNowSec - 100);
    expect(verifier.isIdentityAllowed(id1)).toEqual({ allowed: false, reason: 'revoked' });

    const newerToken = signJwt(rsaKey, {
      sub: 'sub-1',
      id: 'uid-1',
      name: 'Alice',
      iat: baseNowSec - 50,
      exp: baseNowSec + 600,
      jti: 'jti-new',
    });
    const id2 = await verifier.verifyToken(newerToken);
    expect(verifier.isIdentityAllowed(id2)).toEqual({ allowed: true });

    verifier.markTokenRevoked('jti-new', baseNowSec + 600);
    expect(verifier.isIdentityAllowed(id2)).toEqual({ allowed: false, reason: 'token_revoked' });

    // Token without jti can still be revoked by raw token string.
    const rawNoJti = signJwt(rsaKey, {
      sub: 'sub-2',
      iat: baseNowSec,
      exp: baseNowSec + 120,
    });
    const id3 = await verifier.verifyToken(rawNoJti);
    expect(verifier.isIdentityAllowed(id3)).toEqual({ allowed: true });
    verifier.markTokenRevoked(rawNoJti, baseNowSec + 120);
    expect(verifier.isIdentityAllowed(id3)).toEqual({ allowed: false, reason: 'token_revoked' });
    // After expiry, lazy pruning clears the revoked entry and identity check reports expired.
    expect(verifier.isIdentityAllowed(id3, baseNowSec + 200)).toEqual({ allowed: false, reason: 'expired' });
  });
});

describe('CasdoorClient', () => {
  it('builds OIDC PKCE authorize URL and signup URL', () => {
    const client = new CasdoorClient(makeConfig());
    const authUrl = new URL(client.buildAuthorizeUrl({
      state: 'st-1',
      codeChallenge: 'cc-xyz',
    }));
    expect(authUrl.origin + authUrl.pathname).toBe('https://auth.example.test/login/oauth/authorize');
    expect(authUrl.searchParams.get('client_id')).toBe('client-123');
    expect(authUrl.searchParams.get('response_type')).toBe('code');
    expect(authUrl.searchParams.get('redirect_uri')).toBe('https://relay.example.test/relay/console');
    expect(authUrl.searchParams.get('scope')).toBe('openid profile email');
    expect(authUrl.searchParams.get('state')).toBe('st-1');
    expect(authUrl.searchParams.get('code_challenge')).toBe('cc-xyz');
    expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256');

    const signupUrl = new URL(client.buildSignupUrl());
    expect(signupUrl.origin + signupUrl.pathname).toBe('https://auth.example.test/signup/zterm');
    expect(signupUrl.searchParams.get('redirect_uri')).toBe('https://relay.example.test/relay/console');
  });

  it('performs password, refresh_token, authorization_code+PKCE, and userinfo calls', async () => {
    const calls: Array<{ url: string; method: string; body: string; auth: string | null }> = [];
    const fetchFn = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      calls.push({
        url,
        method: init?.method ?? 'GET',
        body: typeof init?.body === 'string' ? init.body : '',
        auth: headers.get('authorization'),
      });
      if (url.endsWith('/api/userinfo')) {
        return makeJsonResponse({ sub: 'u1', name: 'alice', email: 'alice@example.test' });
      }
      return makeJsonResponse({
        access_token: 'at-1',
        refresh_token: 'rt-1',
        id_token: 'id-1',
        token_type: 'Bearer',
        expires_in: 3600,
        scope: 'openid profile email',
      });
    });

    const client = new CasdoorClient(makeConfig(), { fetchFn });
    const pw = await client.loginWithPassword('alice', 'p@ss');
    expect(pw.accessToken).toBe('at-1');
    expect(pw.refreshToken).toBe('rt-1');
    const pwParams = new URLSearchParams(calls[0].body);
    expect(pwParams.get('grant_type')).toBe('password');
    expect(pwParams.get('client_id')).toBe('client-123');
    expect(pwParams.get('client_secret')).toBe('secret-456');
    expect(pwParams.get('username')).toBe('alice');
    expect(pwParams.get('password')).toBe('p@ss');

    await client.refreshAccessToken('rt-0');
    const rtParams = new URLSearchParams(calls[1].body);
    expect(rtParams.get('grant_type')).toBe('refresh_token');
    expect(rtParams.get('refresh_token')).toBe('rt-0');

    await client.exchangeOidcCode({ code: 'c-1', codeVerifier: 'ver-1' });
    const codeParams = new URLSearchParams(calls[2].body);
    expect(codeParams.get('grant_type')).toBe('authorization_code');
    expect(codeParams.get('code')).toBe('c-1');
    expect(codeParams.get('code_verifier')).toBe('ver-1');
    expect(codeParams.get('redirect_uri')).toBe('https://relay.example.test/relay/console');

    const userInfo = await client.fetchUserInfo('at-1');
    expect(userInfo).toMatchObject({ sub: 'u1', name: 'alice' });
    expect(calls[3].auth).toBe('Bearer at-1');
  });

  it('throws CasdoorAuthError on Casdoor 200-with-error OAuth responses', async () => {
    const client = new CasdoorClient(makeConfig(), {
      fetchFn: vi.fn(async () => makeJsonResponse({ error: 'invalid_grant', error_description: 'wrong password' }, 200)),
    });
    await expect(client.loginWithPassword('alice', 'bad')).rejects.toThrow(CasdoorAuthError);
    await expect(client.loginWithPassword('alice', 'bad')).rejects.toMatchObject({
      code: 'oauth_error',
      message: 'wrong password',
    });
  });

  it('verifies webhook secret with constant-time header or Bearer check and fails closed when unset', () => {
    const client = new CasdoorClient(makeConfig({ webhookSecret: 'whsec-top-secret' }));
    expect(client.verifyWebhookSecret({ 'x-zterm-webhook-secret': 'whsec-top-secret' })).toBe(true);
    expect(client.verifyWebhookSecret({ 'X-ZTerm-Webhook-Secret': 'whsec-top-secret' })).toBe(true);
    expect(client.verifyWebhookSecret({ authorization: 'Bearer whsec-top-secret' })).toBe(true);
    expect(client.verifyWebhookSecret(new Headers({ 'X-ZTerm-Webhook-Secret': 'whsec-top-secret' }))).toBe(true);
    expect(client.verifyWebhookSecret({ 'x-zterm-webhook-secret': 'wrong' })).toBe(false);
    expect(client.verifyWebhookSecret({ 'x-zterm-webhook-secret': 'whsec-top-secre' })).toBe(false);
    expect(client.verifyWebhookSecret({})).toBe(false);

    const noSecretClient = new CasdoorClient(makeConfig({ webhookSecret: undefined }));
    expect(noSecretClient.verifyWebhookSecret({ 'x-zterm-webhook-secret': '' })).toBe(false);
    expect(noSecretClient.verifyWebhookSecret({ 'x-zterm-webhook-secret': 'anything' })).toBe(false);
  });

  it('parses Casdoor webhook events including JSON-string object payloads', () => {
    const client = new CasdoorClient(makeConfig());

    expect(client.parseWebhookEvent({
      action: 'update-user',
      user: 'alice',
      extendedUser: { id: 'uid-1', name: 'Alice', isForbidden: true, isDeleted: false },
    })).toEqual({
      kind: 'disable',
      subjectKeys: ['alice', 'uid-1'],
      isForbidden: true,
      isDeleted: false,
      action: 'update-user',
    });

    expect(client.parseWebhookEvent({
      action: 'update-user',
      object: JSON.stringify({ id: 'uid-2', name: 'bob', isForbidden: false, isDeleted: false }),
    })).toEqual({
      kind: 'enable',
      subjectKeys: ['uid-2', 'bob'],
      isForbidden: false,
      isDeleted: false,
      action: 'update-user',
    });

    expect(client.parseWebhookEvent({
      action: 'delete-user',
      extendedUser: { id: 'uid-3', name: 'carol', isDeleted: true },
    })).toEqual({
      kind: 'delete',
      subjectKeys: ['uid-3', 'carol'],
      isForbidden: false,
      isDeleted: true,
      action: 'delete-user',
    });

    expect(client.parseWebhookEvent({ action: 'logout', user: 'dave' })).toEqual({
      kind: 'logout',
      subjectKeys: ['dave'],
      isForbidden: false,
      isDeleted: false,
      action: 'logout',
    });

    expect(client.parseWebhookEvent({ action: 'signup-visit', object: '{bad json' })).toEqual({
      kind: 'ignore',
      subjectKeys: [],
      isForbidden: false,
      isDeleted: false,
      action: 'signup-visit',
    });
  });
});
