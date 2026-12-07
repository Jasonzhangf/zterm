import type { BridgeSettings } from '@zterm/shared';
import { readMacRelayAccount } from '../server-directory/MacRelayAccount';
import type { MacRemoteWindowRoutePolicy } from './MacRemoteWindowClient';

export const CLIPBOARD_SYNC_STORAGE_KEY = 'zterm:mac:clipboard-sync:v1';

const FNV1A_64_OFFSET = 0xcbf29ce484222325n;
const FNV1A_64_PRIME = 0x100000001b3n;
const FNV1A_64_MASK = 0xffffffffffffffffn;

export function fnv1aHex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let hash = FNV1A_64_OFFSET;
  for (let i = 0; i < bytes.length; i += 1) {
    hash ^= BigInt(bytes[i]);
    hash = (hash * FNV1A_64_PRIME) & FNV1A_64_MASK;
  }
  return hash.toString(16).padStart(16, '0');
}

export function buildClipboardTextSignature(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let hash = FNV1A_64_OFFSET;
  for (let i = 0; i < bytes.length; i += 1) {
    hash ^= BigInt(bytes[i]);
    hash = (hash * FNV1A_64_PRIME) & FNV1A_64_MASK;
  }
  return `txt:${bytes.length}:${hash.toString(16).padStart(16, '0')}`;
}

export function buildClipboardImageSignature(pngBase64: string): string {
  const len = pngBase64.length;
  if (len <= 4096) {
    return `img:${len}:${fnv1aHex(pngBase64)}`;
  }
  const midStart = Math.max(0, Math.floor(len / 2) - 512);
  const sample = `${pngBase64.slice(0, 1024)}|${pngBase64.slice(midStart, midStart + 1024)}|${pngBase64.slice(len - 1024)}`;
  return `img:${len}:${fnv1aHex(sample)}`;
}

export function isUrlLikeText(text: string): boolean {
  const trimmed = text.trim();
  return /^https?:\/\/\S+$/i.test(trimmed);
}

export function readClipboardSyncEnabled(): boolean {
  try {
    const raw = window.localStorage?.getItem(CLIPBOARD_SYNC_STORAGE_KEY);
    return raw === null ? true : raw === 'true';
  } catch {
    return true;
  }
}

function deriveRelayStunUrl(turnUrl: string, relayBaseUrl: string): string | null {
  if (turnUrl) {
    const match = turnUrl.match(/^turns?:([^?:]+)(?::(\d+))?/i);
    if (match?.[1]) {
      return `stun:${match[1]}:${match[2] || '3479'}`;
    }
  }
  if (relayBaseUrl) {
    try {
      const host = new URL(relayBaseUrl).hostname;
      if (host) return `stun:${host}:3479`;
    } catch {
      // ignore malformed URL
    }
  }
  return null;
}

export function buildIceServersFromBridgeSettings(
  bridgeSettings: BridgeSettings | undefined,
  routePolicy: MacRemoteWindowRoutePolicy,
): RTCIceServer[] {
  const servers: RTCIceServer[] = [];
  const relayAccount = readMacRelayAccount();
  const turnUrl = bridgeSettings?.traversalRelay?.turnUrl?.trim()
    || bridgeSettings?.turnServerUrl?.trim()
    || relayAccount?.turnUrl?.trim()
    || '';
  const relayBaseUrl = bridgeSettings?.traversalRelay?.relayBaseUrl?.trim()
    || relayAccount?.relayBaseUrl?.trim()
    || '';
  const allowRelay = routePolicy === 'auto' || routePolicy === 'relay-only';
  if (turnUrl && allowRelay) {
    const username = bridgeSettings?.traversalRelay?.turnUsername?.trim()
      || bridgeSettings?.turnUsername?.trim()
      || relayAccount?.turnUsername?.trim()
      || undefined;
    const credential = bridgeSettings?.traversalRelay?.turnCredential
      || bridgeSettings?.turnCredential
      || relayAccount?.turnCredential
      || undefined;
    const turnUrls = [turnUrl];
    if (/transport=udp/i.test(turnUrl)) {
      turnUrls.push(turnUrl.replace(/transport=udp/i, 'transport=tcp'));
    }
    servers.push({
      urls: turnUrls.length > 1 ? turnUrls : turnUrl,
      ...(username ? { username } : {}),
      ...(credential ? { credential } : {}),
    });
  }
  if (routePolicy !== 'relay-only') {
    const stunUrls: string[] = [];
    const relayStun = deriveRelayStunUrl(turnUrl, relayBaseUrl);
    if (relayStun) {
      stunUrls.push(relayStun);
    } else {
      stunUrls.push('stun:stun.cloudflare.com:3478');
    }
    servers.push({ urls: stunUrls });
  }
  return servers;
}
