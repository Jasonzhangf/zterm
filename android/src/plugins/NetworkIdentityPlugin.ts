// @policy-table
import { Capacitor, registerPlugin } from "@capacitor/core";

import { NetworkIdentitySnapshotError } from "../lib/network-identity";
import type { NetworkInterfaceFingerprint } from "../lib/network-identity";

export interface NetworkIdentitySnapshot {
  connected: boolean;
  connectionType: string;
  interfaces: NetworkInterfaceFingerprint[];
}

export interface NetworkIdentityPluginShape {
  snapshot(): Promise<NetworkIdentitySnapshot>;
}

export function requireNativeNetworkInterfaces(
  snapshot: Pick<NetworkIdentitySnapshot, "interfaces">,
): NetworkInterfaceFingerprint[] {
return (!Array.isArray(snapshot.interfaces)) ? (() => {
    throw new NetworkIdentitySnapshotError(
      "NetworkIdentity native snapshot returned invalid interfaces",
    );
  })() : (() => {
for (const entry of snapshot.interfaces) {
    ((!entry
      || typeof entry.name !== 'string'
      || typeof entry.addressesSignature !== 'string'
      || typeof entry.vpn !== 'boolean') ? (() => {
      throw new NetworkIdentitySnapshotError(
        "NetworkIdentity native snapshot returned invalid interface entry",
      );
    })() : undefined);
  }
return snapshot.interfaces;
})();
}

const NetworkIdentityNative = registerPlugin<NetworkIdentityPluginShape>(
  "NetworkIdentity",
);

export function isNativeNetworkIdentitySupported() {
  return Capacitor.isNativePlatform();
}

export async function readNativeNetworkIdentitySnapshot(): Promise<NetworkInterfaceFingerprint[]> {
return (!isNativeNetworkIdentitySupported()) ? (() => {
    throw new NetworkIdentitySnapshotError(
      'NetworkIdentity snapshot requires a native Android runtime',
    );
  })() : (async () => {
const snapshot = await NetworkIdentityNative.snapshot();
return requireNativeNetworkInterfaces(snapshot);
})();
}

export const NetworkIdentityPlugin = NetworkIdentityNative;
