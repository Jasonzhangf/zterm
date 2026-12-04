import type { BridgeSettings } from '@zterm/shared';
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
  return `img:${pngBase64.length}:${fnv1aHex(pngBase64)}`;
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

export function buildIceServersFromBridgeSettings(
  bridgeSettings: BridgeSettings | undefined,
  routePolicy: MacRemoteWindowRoutePolicy,
): RTCIceServer[] {
  const servers: RTCIceServer[] = [];
  const turnUrl = bridgeSettings?.traversalRelay?.turnUrl?.trim()
    || bridgeSettings?.turnServerUrl?.trim()
    || '';
  if (turnUrl && routePolicy !== 'direct-only') {
    const username = bridgeSettings?.traversalRelay?.turnUsername?.trim()
      || bridgeSettings?.turnUsername?.trim()
      || undefined;
    const credential = bridgeSettings?.traversalRelay?.turnCredential
      || bridgeSettings?.turnCredential
      || undefined;
    servers.push({
      urls: turnUrl,
      ...(username ? { username } : {}),
      ...(credential ? { credential } : {}),
    });
  }
  if (routePolicy !== 'relay-only') {
    servers.push({
      urls: [
        'stun:stun.cloudflare.com:3478',
        'stun:stun.l.google.com:19302',
      ],
    });
  }
  return servers;
}
