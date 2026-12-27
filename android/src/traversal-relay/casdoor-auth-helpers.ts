// Runtime parsing/crypto/ui helpers for Casdoor auth; decision tables live in casdoor-auth-policy.ts.
import { createHash, timingSafeEqual } from 'node:crypto';
import type { JsonWebKey } from 'node:crypto';
import type { HeaderRecord } from './casdoor-auth-policy';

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


export function claimAudienceMatches(aud: unknown, expectedAudience: string): boolean {
  if (!expectedAudience) return false;
  if (typeof aud === 'string') return aud === expectedAudience;
  return Array.isArray(aud) && aud.some((entry) => entry === expectedAudience);
}

export function toPublicJsonWebKey(record: Record<string, unknown>): JsonWebKey | null {
  const kty = asTrimmedString(record.kty);
  const optional: { use?: string; alg?: string; kid?: string } = {};
  const use = asTrimmedString(record.use);
  const alg = asTrimmedString(record.alg);
  const kid = asTrimmedString(record.kid);
  if (use) optional.use = use;
  if (alg) optional.alg = alg;
  if (kid) optional.kid = kid;
  if (kty === 'RSA') {
    const n = asTrimmedString(record.n);
    const e = asTrimmedString(record.e);
    if (!n || !e) return null;
    return { kty: 'RSA', n, e, ...optional };
  }
  if (kty === 'EC') {
    const crv = asTrimmedString(record.crv);
    const x = asTrimmedString(record.x);
    const y = asTrimmedString(record.y);
    if (!crv || !x || !y) return null;
    return { kty: 'EC', crv, x, y, ...optional };
  }
  return null;
}
