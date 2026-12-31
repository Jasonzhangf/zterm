import { DEFAULT_RELAY_BASE_URL } from './mobile-config';

export const LEGACY_DEFAULT_TRAVERSAL_RELAY_HOSTS = new Set(['claw.codewhisper.cc']);

export function normalizeTraversalRelayBaseUrl(
  input: string,
  defaultUrl = DEFAULT_RELAY_BASE_URL,
): string {
  const raw = input.trim();
  if (!raw) {
    return '';
  }
  try {
    const parsed = new URL(raw.includes('://') ? raw : `http://${raw}`);
    const normalizedPath = parsed.pathname.replace(/\/+$/, '');
    const segments = normalizedPath.split('/').filter(Boolean);
    const relayIndex = segments.indexOf('relay');
    if (relayIndex >= 0) {
      parsed.pathname = `/${segments.slice(0, relayIndex + 1).join('/')}/`;
    } else if (segments.length > 0) {
      parsed.pathname = `/${segments.join('/')}/relay/`;
    } else {
      parsed.pathname = '/relay/';
    }
    parsed.search = '';
    parsed.hash = '';
    if (LEGACY_DEFAULT_TRAVERSAL_RELAY_HOSTS.has(parsed.hostname)) {
      return defaultUrl;
    }
    return parsed.toString();
  } catch {
    return '';
  }
}

export function normalizeRelayBaseUrl(
  raw?: string,
  fallback = DEFAULT_RELAY_BASE_URL,
): string {
  const trimmed = (raw || '').trim() || fallback;
  return trimmed.endsWith('/') ? trimmed : `${trimmed}/`;
}
