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
  const defaultOnline = typeof navigator === 'undefined' ? true : navigator.onLine !== false;
  const fallback: NativeLocalAddressesSnapshot = {
    connected: defaultOnline,
    connectionType: 'unknown',
    addresses: [],
  };
  const harmonyBridge = (globalThis as typeof globalThis & { ZTermHarmonyNetwork?: HarmonyNetworkBridge }).ZTermHarmonyNetwork;
  try {
    const rawHarmony = harmonyBridge?.getLocalAddressesJson?.();
    const parsedHarmony = typeof rawHarmony === 'string' && rawHarmony.length > 0
      ? (JSON.parse(rawHarmony) as NativeLocalAddressesSnapshot)
      : null;
    return parsedHarmony && Array.isArray(parsedHarmony.addresses)
      ? parsedHarmony
      : isNativeNetworkIdentitySupported()
        ? await NetworkIdentityNative.localAddresses()
        : fallback;
  } catch {
    return fallback;
  }
}

export const NetworkIdentityPlugin = NetworkIdentityNative;
