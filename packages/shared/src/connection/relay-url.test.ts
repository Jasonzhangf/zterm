import { describe, expect, it } from 'vitest';
import { DEFAULT_RELAY_BASE_URL } from './mobile-config';
import {
  normalizeRelayBaseUrl,
  normalizeTraversalRelayBaseUrl,
} from './relay-url';

describe('relay-url', () => {
  it('normalizes traversal relay URLs to canonical /relay/ root and strips query/hash', () => {
    expect(normalizeTraversalRelayBaseUrl('https://coder2.codewhisper.cc')).toBe(
      'https://coder2.codewhisper.cc/relay/',
    );
    expect(normalizeTraversalRelayBaseUrl('https://coder2.codewhisper.cc/relay/devices?x=1#y')).toBe(
      'https://coder2.codewhisper.cc/relay/',
    );
    expect(normalizeTraversalRelayBaseUrl('relay.example.com:8443/custom')).toBe(
      'http://relay.example.com:8443/custom/relay/',
    );
  });

  it('remaps legacy fixed relay host aliases to default URL', () => {
    expect(normalizeTraversalRelayBaseUrl('https://claw.codewhisper.cc:18443/relay/')).toBe(
      DEFAULT_RELAY_BASE_URL,
    );
  });

  it('returns empty string for blank or malformed traversal relay URLs', () => {
    expect(normalizeTraversalRelayBaseUrl('   ')).toBe('');
    expect(normalizeTraversalRelayBaseUrl('http://[::1')).toBe('');
  });

  it('normalizes plain relay base URLs with trailing slash and fallback', () => {
    expect(normalizeRelayBaseUrl('')).toBe(DEFAULT_RELAY_BASE_URL);
    expect(normalizeRelayBaseUrl('http://127.0.0.1:8787')).toBe('http://127.0.0.1:8787/');
    expect(normalizeRelayBaseUrl('http://127.0.0.1:8787/')).toBe('http://127.0.0.1:8787/');
    expect(normalizeRelayBaseUrl(undefined, 'https://custom.example/api/')).toBe(
      'https://custom.example/api/',
    );
  });
});
