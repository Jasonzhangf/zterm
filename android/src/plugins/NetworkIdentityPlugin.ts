import { Capacitor, registerPlugin } from "@capacitor/core";
import type { NativeLocalAddressesSnapshot } from "@zterm/shared";

import { NetworkIdentitySnapshotError } from "../lib/network-identity";
import type { NetworkInterfaceFingerprint } from "../lib/network-identity";

export interface NetworkIdentitySnapshot {
  connected: boolean;
  connectionType: string;
  interfaces: NetworkInterfaceFingerprint[];
}

export interface NetworkIdentityPluginShape {
  snapshot(): Promise<NetworkIdentitySnapshot>;
  localAddresses(): Promise<NativeLocalAddressesSnapshot>;
}

interface HarmonyNetworkBridge {
  getLocalAddressesJson?: () => string;
}

export function requireNativeNetworkInterfaces(
  snapshot: Pick<NetworkIdentitySnapshot, "interfaces">,
): NetworkInterfaceFingerprint[] {
if ((!Array.isArray(snapshot.interfaces))) throw new NetworkIdentitySnapshotError(
  "NetworkIdentity native snapshot returned invalid interfaces",
);
for (const entry of snapshot.interfaces) if ((!entry
      || typeof entry.name !== 'string'
      || typeof entry.addressesSignature !== 'string'
      || typeof entry.vpn !== 'boolean')) throw new NetworkIdentitySnapshotError(
        "NetworkIdentity native snapshot returned invalid interface entry",
      );
return snapshot.interfaces;
}

const NetworkIdentityNative = registerPlugin<NetworkIdentityPluginShape>(
  "NetworkIdentity",
);

export function isNativeNetworkIdentitySupported() {
  return Capacitor.isNativePlatform();
}

export async function readNativeNetworkIdentitySnapshot(): Promise<NetworkInterfaceFingerprint[]> {
if ((!isNativeNetworkIdentitySupported())) throw new NetworkIdentitySnapshotError(
  'NetworkIdentity snapshot requires a native Android runtime',
);
return (async () => {
const snapshot = await NetworkIdentityNative.snapshot();
return requireNativeNetworkInterfaces(snapshot);
})();
}

const HARMONY_LOCAL_ADDRESSES_CACHE_TTL_MS = 2000;
let cachedHarmonyAddresses: { atMs: number; snapshot: NativeLocalAddressesSnapshot } | null = null;

export function invalidateHarmonyLocalAddressesCache(): void {
  cachedHarmonyAddresses = null;
}

export async function readNativeLocalNetworkAddresses(): Promise<NativeLocalAddressesSnapshot> {
  const unavailable: NativeLocalAddressesSnapshot = {
    connected: false,
    connectionType: 'unknown',
    addresses: [],
  };
  const harmonyBridge = (globalThis as typeof globalThis & { ZTermHarmonyNetwork?: HarmonyNetworkBridge }).ZTermHarmonyNetwork;
  try {
    if (harmonyBridge) {
      const now = Date.now();
      if (cachedHarmonyAddresses && now - cachedHarmonyAddresses.atMs < HARMONY_LOCAL_ADDRESSES_CACHE_TTL_MS) {
        return cachedHarmonyAddresses.snapshot;
      }
      // Yield one macrotask so synchronous NetManager IPC never blocks ArkUI's
      // in-flight runJavaScript(NATIVE_FOREGROUND_RESUME_SCRIPT) stack.
      await new Promise<void>((resolve) => {
        if (typeof setTimeout === 'function') setTimeout(resolve, 0);
        else resolve();
      });
      const raw = harmonyBridge.getLocalAddressesJson?.();
      const snapshot = raw && JSON.parse(raw);
      const resolved = Array.isArray(snapshot?.addresses) ? snapshot : unavailable;
      cachedHarmonyAddresses = { atMs: Date.now(), snapshot: resolved };
      return resolved;
    }
    if (isNativeNetworkIdentitySupported()) return await NetworkIdentityNative.localAddresses();
    return { ...unavailable, connected: typeof navigator !== 'undefined' && navigator.onLine === true };
  } catch {
    return unavailable;
  }
}

export const NetworkIdentityPlugin = NetworkIdentityNative;
