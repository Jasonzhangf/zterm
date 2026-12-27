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

export async function readNativeLocalNetworkAddresses(): Promise<NativeLocalAddressesSnapshot> {
  const unavailable: NativeLocalAddressesSnapshot = {
    connected: false,
    connectionType: 'unknown',
    addresses: [],
  };
  const harmonyBridge = (globalThis as typeof globalThis & { ZTermHarmonyNetwork?: HarmonyNetworkBridge }).ZTermHarmonyNetwork;
  try {
    if (harmonyBridge) {
      const raw = harmonyBridge.getLocalAddressesJson?.();
      const snapshot = raw && JSON.parse(raw);
      return Array.isArray(snapshot?.addresses) ? snapshot : unavailable;
    }
    if (isNativeNetworkIdentitySupported()) return await NetworkIdentityNative.localAddresses();
    return { ...unavailable, connected: typeof navigator !== 'undefined' && navigator.onLine === true };
  } catch {
    return unavailable;
  }
}

export const NetworkIdentityPlugin = NetworkIdentityNative;
