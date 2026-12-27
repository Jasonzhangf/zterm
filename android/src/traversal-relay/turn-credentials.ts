// @policy-table
import { decideWorkspaceOrdered } from '@zterm/shared/workspace/workspace-policy-wasm';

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

export type TurnVerifyFailureReason = 'invalid_secret' | 'malformed_username' | 'expired' | 'invalid_credential';

export interface TurnCredentialVerifyResult {
  valid: boolean;
  reason?: TurnVerifyFailureReason;
  expiresAtUnix?: number;
  userId?: string;
}

export type TurnIssueMode = 'EPHEMERAL' | 'STATIC' | 'NONE';

export interface TurnIssueModeFacts {
  hasUrls: boolean;
  hasSharedSecret: boolean;
  hasStaticUsername: boolean;
  hasStaticCredential: boolean;
}

export interface TurnIssueModeRule {
  hasUrls?: boolean;
  hasSharedSecret?: boolean;
  hasStaticUsername?: boolean;
  hasStaticCredential?: boolean;
  mode: TurnIssueMode;
}

export const TURN_ISSUE_MODE_RULES: readonly TurnIssueModeRule[] = [
  { hasUrls: false, mode: 'NONE' },
  { hasSharedSecret: true, mode: 'EPHEMERAL' },
  { hasStaticUsername: true, hasStaticCredential: true, mode: 'STATIC' },
  { mode: 'NONE' },
];

export function decideTurnIssueMode(
  facts: TurnIssueModeFacts,
  rules: readonly TurnIssueModeRule[] = TURN_ISSUE_MODE_RULES,
): TurnIssueMode {
  return decideWorkspaceOrdered(rules, { ...facts })?.mode ?? 'NONE';
}

export interface TurnVerifyFacts {
  hasSecret: boolean;
  hasValidSeparator: boolean;
  validExpiryDigits: boolean;
  hasUserId: boolean;
  isExpired: boolean;
  credentialMatches: boolean;
}

export interface TurnVerifyRule {
  hasSecret?: boolean;
  hasValidSeparator?: boolean;
  validExpiryDigits?: boolean;
  hasUserId?: boolean;
  isExpired?: boolean;
  credentialMatches?: boolean;
  valid: boolean;
  reason?: TurnVerifyFailureReason;
}

export const TURN_VERIFY_RULES: readonly TurnVerifyRule[] = [
  { hasSecret: false, valid: false, reason: 'invalid_secret' },
  { hasValidSeparator: false, valid: false, reason: 'malformed_username' },
  { validExpiryDigits: false, valid: false, reason: 'malformed_username' },
  { hasUserId: false, valid: false, reason: 'malformed_username' },
  { isExpired: true, valid: false, reason: 'expired' },
  { credentialMatches: false, valid: false, reason: 'invalid_credential' },
  { valid: true },
];

export function decideTurnVerifyOutcome(
  facts: TurnVerifyFacts,
  rules: readonly TurnVerifyRule[] = TURN_VERIFY_RULES,
): { valid: boolean; reason?: TurnVerifyFailureReason } {
  const matched = decideWorkspaceOrdered(rules, { ...facts });
  const results: Record<string, { valid: boolean; reason?: TurnVerifyFailureReason }> = {
    true: { valid: true },
    false: { valid: false, reason: matched?.reason ?? 'invalid_credential' },
  };
  return results[String(matched?.valid ?? false)];
}

export {
  issueTurnCredentials,
  resolveTurnCredentialConfigFromEnv,
  verifyTurnCredential,
} from './turn-credentials-runtime';
