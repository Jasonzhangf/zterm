import { describe, expect, it } from 'vitest';
import {
  applyBearerAuthHeader,
  buildBearerAuthHeader,
  normalizeCredentialToken,
  withBearerAuthHeaders,
} from './auth-headers';

describe('credential-domain auth headers', () => {
  it('normalizes whitespace and omits Authorization when empty', () => {
    expect(normalizeCredentialToken('  abc  ')).toBe('abc');
    expect(normalizeCredentialToken('   ')).toBe('');
    expect(normalizeCredentialToken(null)).toBe('');
    expect(buildBearerAuthHeader('daemon_auth', '  ')).toEqual({});
    expect(buildBearerAuthHeader('relay_access', '  tok-1  ')).toEqual({
      Authorization: 'Bearer tok-1',
    });
  });

  it('merges extra headers and applies to both plain objects and Headers', () => {
    expect(withBearerAuthHeaders('local_v1', 'tok-2', { 'Content-Type': 'application/json' })).toEqual({
      'Content-Type': 'application/json',
      Authorization: 'Bearer tok-2',
    });
    const record: Record<string, string> = {};
    applyBearerAuthHeader(record, 'daemon_auth', 'tok-3');
    expect(record.Authorization).toBe('Bearer tok-3');

    const headers = new Headers();
    applyBearerAuthHeader(headers, 'relay_access', 'tok-4');
    expect(headers.get('Authorization')).toBe('Bearer tok-4');
    applyBearerAuthHeader(headers, 'relay_access', '  ');
    expect(headers.get('Authorization')).toBe('Bearer tok-4');
  });
});
