import { createHmac, createHash, timingSafeEqual } from 'node:crypto';

export const DEFAULT_TURN_TTL_SECONDS = 7200;

export interface TurnCredentialConfig {
  urls: string[];
  sharedSecret?: string;
  ttlSeconds?: number;
  staticUsername?: string;
  staticCredential?: string;
}

export interface EphemeralTurnCredentials {
  url: string;
  urls: string[];
  username: string;
  credential: string;
  ttlSeconds: number;
  expiresAt: string;
  mode: 'ephemeral';
}

export interface StaticTurnCredentials {
  url: string;
  urls: string[];
  username: string;
  credential: string;
  mode: 'static';
}

export type IssuedTurnCredentials = EphemeralTurnCredentials | StaticTurnCredentials;

export interface TurnCredentialVerifyResult {
  valid: boolean;
  reason?: 'invalid_secret' | 'malformed_username' | 'expired' | 'invalid_credential';
  expiresAtUnix?: number;
  userId?: string;
}

function asTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function parseUrlList(rawValues: readonly (string | undefined)[]): string[] {
  const seen = new Set<string>();
  const urls: string[] = [];
  for (const raw of rawValues) {
    const text = asTrimmedString(raw);
    if (!text) continue;
    for (const part of text.split(',')) {
      const candidate = part.trim();
      if (!candidate || seen.has(candidate)) continue;
      seen.add(candidate);
      urls.push(candidate);
    }
  }
  return urls;
}

function normalizePositiveInt(raw: unknown, fallback: number): number {
  const numeric = typeof raw === 'number' ? raw : Number.parseInt(asTrimmedString(raw), 10);
  return Number.isFinite(numeric) && numeric > 0 ? Math.floor(numeric) : fallback;
}

function sanitizeTurnUserId(userId: string): string {
  const cleaned = asTrimmedString(userId).replace(/[:\s\x00-\x1f\x7f]+/g, '_').replace(/^_+|_+$/g, '');
  return cleaned || 'anon';
}

function computeCoturnHmac(sharedSecret: string, username: string): string {
  return createHmac('sha1', sharedSecret).update(username, 'utf-8').digest('base64');
}

function constantTimeEquals(expected: string, actual: string): boolean {
  const a = createHash('sha256').update(expected, 'utf-8').digest();
  const b = createHash('sha256').update(actual, 'utf-8').digest();
  return timingSafeEqual(a, b);
}

export function resolveTurnCredentialConfigFromEnv(env: NodeJS.ProcessEnv = process.env): TurnCredentialConfig | null {
  const urls = parseUrlList([env.ZTERM_TURN_URLS, env.ZTERM_TURN_URL]);
  if (urls.length === 0) return null;
  const sharedSecret = asTrimmedString(env.ZTERM_TURN_SHARED_SECRET);
  const staticUsername = asTrimmedString(env.ZTERM_TURN_USERNAME);
  const staticCredential = asTrimmedString(env.ZTERM_TURN_CREDENTIAL);
  return {
    urls,
    ...(sharedSecret ? { sharedSecret } : {}),
    ttlSeconds: normalizePositiveInt(env.ZTERM_TURN_TTL_SECONDS, DEFAULT_TURN_TTL_SECONDS),
    ...(staticUsername ? { staticUsername } : {}),
    ...(staticCredential ? { staticCredential } : {}),
  };
}

export function issueTurnCredentials(
  config: TurnCredentialConfig | null | undefined,
  userId: string,
  nowUnixSec?: number,
): IssuedTurnCredentials | null {
  if (!config || !Array.isArray(config.urls) || config.urls.length === 0) {
    return null;
  }
  const urls = parseUrlList(config.urls);
  if (urls.length === 0) return null;

  const sharedSecret = asTrimmedString(config.sharedSecret);
  if (sharedSecret) {
    const ttlSeconds = normalizePositiveInt(config.ttlSeconds, DEFAULT_TURN_TTL_SECONDS);
    const baseUnix = Math.floor(nowUnixSec ?? Date.now() / 1000);
    const expiresAtUnix = baseUnix + ttlSeconds;
    const username = `${expiresAtUnix}:${sanitizeTurnUserId(userId)}`;
    const credential = computeCoturnHmac(sharedSecret, username);
    return {
      url: urls[0],
      urls,
      username,
      credential,
      ttlSeconds,
      expiresAt: new Date(expiresAtUnix * 1000).toISOString(),
      mode: 'ephemeral',
    };
  }

  const staticUsername = asTrimmedString(config.staticUsername);
  const staticCredential = asTrimmedString(config.staticCredential);
  if (staticUsername && staticCredential) {
    return {
      url: urls[0],
      urls,
      username: staticUsername,
      credential: staticCredential,
      mode: 'static',
    };
  }

  return null;
}

export function verifyTurnCredential(
  sharedSecret: string,
  username: string,
  credential: string,
  nowUnixSec?: number,
): TurnCredentialVerifyResult {
  const secret = asTrimmedString(sharedSecret);
  if (!secret) {
    return { valid: false, reason: 'invalid_secret' };
  }
  const separatorIndex = username.indexOf(':');
  if (separatorIndex <= 0 || separatorIndex >= username.length - 1) {
    return { valid: false, reason: 'malformed_username' };
  }
  const expiryText = username.slice(0, separatorIndex);
  const userId = username.slice(separatorIndex + 1);
  if (!/^\d+$/.test(expiryText) || !userId) {
    return { valid: false, reason: 'malformed_username' };
  }
  const expiresAtUnix = Number.parseInt(expiryText, 10);
  const currentUnix = Math.floor(nowUnixSec ?? Date.now() / 1000);
  if (!Number.isFinite(expiresAtUnix) || currentUnix >= expiresAtUnix) {
    return { valid: false, reason: 'expired', expiresAtUnix, userId };
  }
  const expected = computeCoturnHmac(secret, username);
  if (!constantTimeEquals(expected, credential)) {
    return { valid: false, reason: 'invalid_credential', expiresAtUnix, userId };
  }
  return { valid: true, expiresAtUnix, userId };
}
