// Runtime issuance/verification for TURN credentials; decision tables live in turn-credentials.ts.
import { createHmac } from 'node:crypto';
import { asTrimmedString, constantTimeEquals, parsePositiveInt } from './casdoor-auth-helpers';
import {
  DEFAULT_TURN_TTL_SECONDS,
  decideTurnIssueMode,
  decideTurnVerifyOutcome,
  type IssuedTurnCredentials,
  type TurnCredentialConfig,
  type TurnCredentialVerifyResult,
  type TurnIssueMode,
} from './turn-credentials';

function parseUrlList(rawValues: readonly (string | undefined)[]): string[] {
  return Array.from(new Set(
    rawValues
      .map(asTrimmedString)
      .filter(Boolean)
      .flatMap((text) => text.split(',').map((part) => part.trim()).filter(Boolean)),
  ));
}

function sanitizeTurnUserId(userId: string): string {
  const cleaned = asTrimmedString(userId).replace(/[:\s\x00-\x1f\x7f]+/g, '_').replace(/^_+|_+$/g, '');
  return cleaned || 'anon';
}

function computeCoturnHmac(sharedSecret: string, username: string): string {
  return createHmac('sha1', sharedSecret).update(username, 'utf-8').digest('base64');
}

export function resolveTurnCredentialConfigFromEnv(env: NodeJS.ProcessEnv = process.env): TurnCredentialConfig | null {
  const urls = parseUrlList([env.ZTERM_TURN_URLS, env.ZTERM_TURN_URL]);
  const sharedSecret = asTrimmedString(env.ZTERM_TURN_SHARED_SECRET);
  const staticUsername = asTrimmedString(env.ZTERM_TURN_USERNAME);
  const staticCredential = asTrimmedString(env.ZTERM_TURN_CREDENTIAL);
  return urls.length === 0
    ? null
    : {
      urls,
      ...(sharedSecret ? { sharedSecret } : {}),
      ttlSeconds: parsePositiveInt(env.ZTERM_TURN_TTL_SECONDS, DEFAULT_TURN_TTL_SECONDS),
      ...(staticUsername ? { staticUsername } : {}),
      ...(staticCredential ? { staticCredential } : {}),
    };
}

export function issueTurnCredentials(
  config: TurnCredentialConfig | null | undefined,
  userId: string,
  nowUnixSec?: number,
): IssuedTurnCredentials | null {
  const urls = config && Array.isArray(config.urls) ? parseUrlList(config.urls) : [];
  const sharedSecret = asTrimmedString(config?.sharedSecret);
  const staticUsername = asTrimmedString(config?.staticUsername);
  const staticCredential = asTrimmedString(config?.staticCredential);
  const mode = decideTurnIssueMode({
    hasUrls: urls.length > 0,
    hasSharedSecret: Boolean(sharedSecret),
    hasStaticUsername: Boolean(staticUsername),
    hasStaticCredential: Boolean(staticCredential),
  });
  const issuers: Record<TurnIssueMode, () => IssuedTurnCredentials | null> = {
    EPHEMERAL: () => {
      const ttlSeconds = parsePositiveInt(config?.ttlSeconds, DEFAULT_TURN_TTL_SECONDS);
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
    },
    STATIC: () => ({
      url: urls[0],
      urls,
      username: staticUsername,
      credential: staticCredential,
      mode: 'static',
    }),
    NONE: () => null,
  };
  return issuers[mode]();
}

export function verifyTurnCredential(
  sharedSecret: string,
  username: string,
  credential: string,
  nowUnixSec?: number,
): TurnCredentialVerifyResult {
  const secret = asTrimmedString(sharedSecret);
  const separatorIndex = username.indexOf(':');
  const hasValidSeparator = separatorIndex > 0 && separatorIndex < username.length - 1;
  const expiryText = hasValidSeparator ? username.slice(0, separatorIndex) : '';
  const userId = hasValidSeparator ? username.slice(separatorIndex + 1) : '';
  const validExpiryDigits = /^\d+$/.test(expiryText);
  const expiresAtUnix = validExpiryDigits ? Number.parseInt(expiryText, 10) : Number.NaN;
  const currentUnix = Math.floor(nowUnixSec ?? Date.now() / 1000);
  const isExpired = !Number.isFinite(expiresAtUnix) || currentUnix >= expiresAtUnix;
  const credentialMatches = Boolean(secret) && hasValidSeparator && validExpiryDigits && !isExpired
    ? constantTimeEquals(computeCoturnHmac(secret, username), credential)
    : false;
  const decision = decideTurnVerifyOutcome({
    hasSecret: Boolean(secret),
    hasValidSeparator,
    validExpiryDigits,
    hasUserId: Boolean(userId),
    isExpired,
    credentialMatches,
  });
  return decision.valid
    ? { valid: true, expiresAtUnix, userId }
    : (decision.reason === 'invalid_secret' || decision.reason === 'malformed_username'
      ? { valid: false, reason: decision.reason }
      : { valid: false, reason: decision.reason, expiresAtUnix, userId });
}
