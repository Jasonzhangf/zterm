/**
 * Single credential-domain egress helper for HTTP/WS Bearer authorization headers.
 *
 * Enforces Non-Replayable Credential & Domain Isolation: only `daemon_auth`,
 * `relay_access`, and `local_v1` domains may be sent as HTTP Bearer headers.
 * Relay `signalToken` is intentionally excluded from this domain union.
 */

export type CredentialDomain = 'daemon_auth' | 'relay_access' | 'local_v1';

export function normalizeCredentialToken(token: string | null | undefined): string {
  return typeof token === 'string' ? token.trim() : '';
}

export function buildBearerAuthHeader(
  _domain: CredentialDomain,
  token: string | null | undefined,
): Record<string, string> {
  const normalized = normalizeCredentialToken(token);
  return normalized ? { Authorization: `Bearer ${normalized}` } : {};
}

export function withBearerAuthHeaders(
  domain: CredentialDomain,
  token: string | null | undefined,
  extra?: Record<string, string>,
): Record<string, string> {
  const auth = buildBearerAuthHeader(domain, token);
  return extra ? { ...extra, ...auth } : auth;
}

export function applyBearerAuthHeader(
  headers: Headers | Record<string, string>,
  domain: CredentialDomain,
  token: string | null | undefined,
): void {
  const auth = buildBearerAuthHeader(domain, token);
  if (!auth.Authorization) return;
  if (typeof Headers !== 'undefined' && headers instanceof Headers) {
    headers.set('Authorization', auth.Authorization);
  } else {
    (headers as Record<string, string>).Authorization = auth.Authorization;
  }
}
