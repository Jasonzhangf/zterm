import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TURN_TTL_SECONDS,
  issueTurnCredentials,
  resolveTurnCredentialConfigFromEnv,
  verifyTurnCredential,
} from './turn-credentials';

describe('resolveTurnCredentialConfigFromEnv', () => {
  it('returns null when no TURN URL is configured', () => {
    expect(resolveTurnCredentialConfigFromEnv({})).toBeNull();
    expect(resolveTurnCredentialConfigFromEnv({ ZTERM_TURN_SHARED_SECRET: 'secret' })).toBeNull();
  });

  it('parses single and comma-separated URLs with deduplication and default TTL', () => {
    const config = resolveTurnCredentialConfigFromEnv({
      ZTERM_TURN_URLS: 'turn:relay.example.test:3478?transport=udp, turns:relay.example.test:5349',
      ZTERM_TURN_URL: 'turn:relay.example.test:3478?transport=udp',
      ZTERM_TURN_SHARED_SECRET: 'my-secret',
    });
    expect(config).toEqual({
      urls: [
        'turn:relay.example.test:3478?transport=udp',
        'turns:relay.example.test:5349',
      ],
      sharedSecret: 'my-secret',
      ttlSeconds: DEFAULT_TURN_TTL_SECONDS,
    });
  });

  it('parses custom TTL and static fallback fields', () => {
    const config = resolveTurnCredentialConfigFromEnv({
      ZTERM_TURN_URL: 'turn:turn.example.test:3478',
      ZTERM_TURN_TTL_SECONDS: '3600',
      ZTERM_TURN_USERNAME: 'static-user',
      ZTERM_TURN_CREDENTIAL: 'static-pass',
    });
    expect(config).toEqual({
      urls: ['turn:turn.example.test:3478'],
      ttlSeconds: 3600,
      staticUsername: 'static-user',
      staticCredential: 'static-pass',
    });
  });
});

describe('issueTurnCredentials & verifyTurnCredential', () => {
  it('issues RFC coturn HMAC-SHA1 ephemeral credentials and verifies them', () => {
    const nowSec = 1_750_000_000;
    const secret = 'coturn-hmac-shared-secret';
    const issued = issueTurnCredentials(
      {
        urls: ['turn:relay.example.test:3478', 'turns:relay.example.test:5349'],
        sharedSecret: secret,
        ttlSeconds: 7200,
      },
      'user:with spaces/1',
      nowSec,
    );

    expect(issued).not.toBeNull();
    expect(issued?.mode).toBe('ephemeral');
    if (!issued || issued.mode !== 'ephemeral') throw new Error('expected ephemeral credentials');

    const expectedExpiry = nowSec + 7200;
    const expectedUsername = `${expectedExpiry}:user_with_spaces/1`;
    const expectedCredential = createHmac('sha1', secret).update(expectedUsername).digest('base64');

    expect(issued).toEqual({
      url: 'turn:relay.example.test:3478',
      urls: ['turn:relay.example.test:3478', 'turns:relay.example.test:5349'],
      username: expectedUsername,
      credential: expectedCredential,
      ttlSeconds: 7200,
      expiresAt: new Date(expectedExpiry * 1000).toISOString(),
      mode: 'ephemeral',
    });

    expect(verifyTurnCredential(secret, issued.username, issued.credential, nowSec + 100)).toEqual({
      valid: true,
      expiresAtUnix: expectedExpiry,
      userId: 'user_with_spaces/1',
    });

    expect(verifyTurnCredential(secret, issued.username, issued.credential, expectedExpiry)).toEqual({
      valid: false,
      reason: 'expired',
      expiresAtUnix: expectedExpiry,
      userId: 'user_with_spaces/1',
    });

    expect(verifyTurnCredential('wrong-secret', issued.username, issued.credential, nowSec)).toEqual({
      valid: false,
      reason: 'invalid_credential',
      expiresAtUnix: expectedExpiry,
      userId: 'user_with_spaces/1',
    });
  });

  it('sanitizes empty userId to anon', () => {
    const issued = issueTurnCredentials(
      { urls: ['turn:t.example:3478'], sharedSecret: 's' },
      '   ::  ',
      1_000,
    );
    expect(issued?.username).toBe('8200:anon');
  });

  it('falls back to static credentials when sharedSecret is unset', () => {
    const issued = issueTurnCredentials(
      {
        urls: ['turn:relay.example.test:3478'],
        staticUsername: 'legacy-u',
        staticCredential: 'legacy-p',
      },
      'user-1',
    );
    expect(issued).toEqual({
      url: 'turn:relay.example.test:3478',
      urls: ['turn:relay.example.test:3478'],
      username: 'legacy-u',
      credential: 'legacy-p',
      mode: 'static',
    });
  });

  it('returns null when config is missing or lacks both secret and complete static creds', () => {
    expect(issueTurnCredentials(null, 'u1')).toBeNull();
    expect(issueTurnCredentials({ urls: [] }, 'u1')).toBeNull();
    expect(issueTurnCredentials({ urls: ['turn:t.example:3478'] }, 'u1')).toBeNull();
    expect(issueTurnCredentials({ urls: ['turn:t.example:3478'], staticUsername: 'u' }, 'u1')).toBeNull();
  });

  it('rejects malformed usernames and empty secrets in verifyTurnCredential', () => {
    expect(verifyTurnCredential('', '100:u', 'abc', 50)).toEqual({ valid: false, reason: 'invalid_secret' });
    expect(verifyTurnCredential('s', 'no-colon', 'abc', 50)).toEqual({ valid: false, reason: 'malformed_username' });
    expect(verifyTurnCredential('s', 'notanumber:u', 'abc', 50)).toEqual({ valid: false, reason: 'malformed_username' });
    expect(verifyTurnCredential('s', '100:', 'abc', 50)).toEqual({ valid: false, reason: 'malformed_username' });
  });
});
