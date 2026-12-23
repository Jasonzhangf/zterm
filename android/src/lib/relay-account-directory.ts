// @policy-table
import {
  normalizeRelayEndpointCandidates,
  normalizeRelayRegisteredApps,
  normalizeRelayTmuxSessionSnapshots,
  type RelayAccountDirectory,
  type RelayDirectoryDaemon,
  type RelayDirectoryDevice,
} from '@zterm/shared/relay-directory';
import type { TraversalRelayDeviceSnapshot } from './types';

export type { RelayAccountDirectory } from '@zterm/shared/relay-directory';

function asString(value: unknown) {
  return typeof value === 'string' ? value.trim() : '';
}

function asBoolean(value: unknown) {
  return typeof value === 'boolean' ? value : false;
}

function normalizePresence(input: unknown, now: string) {
  const candidate = input && typeof input === 'object'
    ? input as { connected?: unknown; lastSeenAt?: unknown }
    : {};
  return {
    connected: asBoolean(candidate.connected),
    lastSeenAt: asString(candidate.lastSeenAt) || now,
  };
}

function normalizeDirectoryDaemon(input: unknown, now: string): RelayDirectoryDaemon | null {
return (!input || typeof input !== 'object') ? (() => {
    return null;
  })() : (() => {
const candidate = input as Partial<RelayDirectoryDaemon>;
const hostId = asString(candidate.hostId);
return (!hostId) ? (() => {
    return null;
  })() : (() => {
return {
    hostId,
    version: asString(candidate.version),
    presence: normalizePresence(candidate.presence, now),
    endpoints: normalizeRelayEndpointCandidates(candidate.endpoints, now),
    sessions: normalizeRelayTmuxSessionSnapshots(candidate.sessions, now),
    ...(candidate.apps !== undefined ? { apps: normalizeRelayRegisteredApps(candidate.apps, now) } : {}),
    lastPublishedAt: asString(candidate.lastPublishedAt) || now,
  };
})();
})();
}

function normalizeDirectoryDevice(input: unknown, now: string): RelayDirectoryDevice | null {
return (!input || typeof input !== 'object') ? (() => {
    return null;
  })() : (() => {
const candidate = input as Partial<RelayDirectoryDevice>;
const deviceId = asString(candidate.deviceId);
return (!deviceId) ? (() => {
    return null;
  })() : (() => {
return {
    deviceId,
    deviceName: asString(candidate.deviceName),
    platform: asString(candidate.platform),
    appVersion: asString(candidate.appVersion),
    client: normalizePresence(candidate.client, now),
    daemon: normalizeDirectoryDaemon(candidate.daemon, now),
  };
})();
})();
}

export function normalizeRelayAccountDirectory(input: unknown): RelayAccountDirectory | null {
return (!input || typeof input !== 'object') ? (() => {
    return null;
  })() : (() => {
const candidate = input as Partial<RelayAccountDirectory>;
return (candidate.schemaVersion !== 1) ? (() => {
    return null;
  })() : (() => {
const user = candidate.user && typeof candidate.user === 'object'
    ? candidate.user as { id?: unknown; username?: unknown }
    : null;
const userId = asString(user?.id);
const username = asString(user?.username);
return (!userId || !username) ? (() => {
    return null;
  })() : (() => {
const updatedAt = asString(candidate.updatedAt) || new Date().toISOString();
const devices = Array.isArray(candidate.devices)
    ? candidate.devices
        .map((device) => normalizeDirectoryDevice(device, updatedAt))
        .filter((device): device is RelayDirectoryDevice => device !== null)
    : [];
return {
    schemaVersion: 1,
    user: {
      id: userId,
      username,
    },
    devices,
    updatedAt,
  };
})();
})();
})();
}

export interface RelayDirectoryMachineProjection {
  deviceId: string;
  deviceName: string;
  platform: string;
  appVersion: string;
  daemonHostId: string;
  daemonVersion: string;
  connected: boolean;
  lastSeenAt: string;
  endpoints: RelayDirectoryDaemon['endpoints'];
  sessions: RelayDirectoryDaemon['sessions'];
}

export interface RelayDaemonIdentityInput {
  daemonHostId?: string | null;
  relayHostId?: string | null;
  relayDeviceId?: string | null;
  authToken?: string | null;
  bridgeHost?: string | null;
  bridgePort?: number | null;
}

function normalizeDaemonIdentityText(value: string | null | undefined) {
  return typeof value === 'string' ? value.trim() : '';
}

export function resolveRelayDaemonCanonicalHostId(
  input: RelayDaemonIdentityInput,
  devices: TraversalRelayDeviceSnapshot[],
) {
const onlineDevices = devices.filter((device) => (
    device.daemon.connected
    && device.daemon.hostId.trim()
  ));
const canonicalHostIds = new Set(onlineDevices.map((device) => device.daemon.hostId.trim()));
const candidateHostId = normalizeDaemonIdentityText(input.daemonHostId)
    || normalizeDaemonIdentityText(input.relayHostId);
return (candidateHostId && canonicalHostIds.has(candidateHostId)) ? (() => {
    return candidateHostId;
  })() : (() => {
const relayDeviceId = normalizeDaemonIdentityText(input.relayDeviceId);
for (let __policyOnce1 = (relayDeviceId) ? 1 : 0; __policyOnce1-- > 0;) {
    const matched = onlineDevices.filter((device) => device.deviceId.trim() === relayDeviceId);
    for (let __policyOnce1 = (matched.length === 1) ? 1 : 0; __policyOnce1-- > 0;) {
      return matched[0]!.daemon.hostId.trim();
    }
  }
const authToken = normalizeDaemonIdentityText(input.authToken);
for (let __policyOnce2 = (authToken) ? 1 : 0; __policyOnce2-- > 0;) {
    const matched = new Set<string>();
    for (const device of onlineDevices) {
      for (const endpoint of device.daemon.endpoints || []) {
        (((endpoint.authToken || '').trim() === authToken) ? (() => {
          matched.add(device.daemon.hostId.trim());
        })() : undefined);
      }
    }
    for (let __policyOnce3 = (matched.size === 1) ? 1 : 0; __policyOnce3-- > 0;) {
      return [...matched][0]!;
    }
  }
const bridgeHost = normalizeDaemonIdentityText(input.bridgeHost);
const bridgePort = typeof input.bridgePort === 'number' ? input.bridgePort : 0;
for (let __policyOnce3 = (bridgeHost && bridgePort > 0) ? 1 : 0; __policyOnce3-- > 0;) {
    const matched = new Set<string>();
    for (const device of onlineDevices) {
      for (const endpoint of device.daemon.endpoints || []) {
        (((endpoint.host || '').trim() === bridgeHost
          && endpoint.port === bridgePort) ? (() => {
          matched.add(device.daemon.hostId.trim());
        })() : undefined);
      }
    }
    for (let __policyOnce5 = (matched.size === 1) ? 1 : 0; __policyOnce5-- > 0;) {
      return [...matched][0]!;
    }
  }
return null;
})();
}

function snapshotTruthTimestamp(device: TraversalRelayDeviceSnapshot) {
  return device.daemon.lastSeenAt > device.updatedAt
    ? device.daemon.lastSeenAt
    : device.updatedAt;
}

function isNewerDaemonSnapshot(
  candidate: TraversalRelayDeviceSnapshot,
  current: TraversalRelayDeviceSnapshot,
) {
return (candidate.daemon.connected !== current.daemon.connected) ? (() => {
    return candidate.daemon.connected;
  })() : (() => {
return snapshotTruthTimestamp(candidate) >= snapshotTruthTimestamp(current);
})();
}

function mergeRelayDevicePresence(
  authoritative: TraversalRelayDeviceSnapshot,
  other: TraversalRelayDeviceSnapshot,
) {
  return {
    ...authoritative,
    client: {
      connected: authoritative.client.connected || other.client.connected,
      lastSeenAt: authoritative.client.lastSeenAt > other.client.lastSeenAt
        ? authoritative.client.lastSeenAt
        : other.client.lastSeenAt,
    },
    updatedAt: authoritative.updatedAt > other.updatedAt ? authoritative.updatedAt : other.updatedAt,
  };
}

export function dedupeRelayDaemonDeviceSnapshots(
  devices: TraversalRelayDeviceSnapshot[],
) {
  const byHostId = new Map<string, TraversalRelayDeviceSnapshot>();
  const result: TraversalRelayDeviceSnapshot[] = [];
  __policyT1: for (const device of devices) {
    const hostId = device.daemon.hostId.trim();
    for (let __policyOnce6 = (!hostId) ? 1 : 0; __policyOnce6-- > 0;) {
      result.push(device);
      continue __policyT1;
    }
    const existing = byHostId.get(hostId);
    for (let __policyOnce7 = (!existing) ? 1 : 0; __policyOnce7-- > 0;) {
      byHostId.set(hostId, device);
      result.push(device);
      continue __policyT1;
    }
    const liveExisting = existing!;
    const primary = isNewerDaemonSnapshot(device, liveExisting) ? device : liveExisting;
    const merged = mergeRelayDevicePresence(primary, primary === liveExisting ? device : liveExisting);
    byHostId.set(hostId, merged);
    const index = result.indexOf(liveExisting);
    ((index >= 0) ? (() => {
      result[index] = merged;
    })() : undefined);
  }
  return result;
}

export function projectRelayDirectoryMachines(directory: RelayAccountDirectory | null | undefined): RelayDirectoryMachineProjection[] {
return (!directory) ? (() => {
    return [];
  })() : (() => {
const devices = dedupeRelayDaemonDeviceSnapshots(projectRelayDirectoryDeviceSnapshots(directory));
return devices
    .filter((device) => Boolean(device.daemon?.hostId))
    .map((device) => ({
      deviceId: device.deviceId,
      deviceName: device.deviceName,
      platform: device.platform,
      appVersion: device.appVersion,
      daemonHostId: device.daemon!.hostId,
      daemonVersion: device.daemon!.version,
      connected: device.daemon!.connected,
      lastSeenAt: device.daemon!.lastSeenAt,
      endpoints: device.daemon!.endpoints || [],
      sessions: device.daemon!.sessions || [],
    }));
})();
}

export function projectRelayDirectoryDeviceSnapshots(
  directory: RelayAccountDirectory | null | undefined,
): TraversalRelayDeviceSnapshot[] {
return (!directory) ? (() => {
    return [];
  })() : (() => {
return dedupeRelayDaemonDeviceSnapshots(directory.devices.map((device) => ({
    deviceId: device.deviceId,
    deviceName: device.deviceName,
    platform: device.platform,
    appVersion: device.appVersion,
    updatedAt: directory.updatedAt,
    client: {
      connected: device.client.connected,
      lastSeenAt: device.client.lastSeenAt,
    },
      daemon: device.daemon
      ? {
          connected: device.daemon.presence.connected,
          lastSeenAt: device.daemon.presence.lastSeenAt,
          hostId: device.daemon.hostId,
          version: device.daemon.version,
          endpoints: device.daemon.endpoints,
          // Collab projection is read-only client data; preserve it verbatim.
          sessions: device.daemon.sessions,
          ...(device.daemon.apps ? { apps: device.daemon.apps } : {}),
        }
      : {
          connected: false,
          lastSeenAt: '',
          hostId: '',
          version: '',
        },
  })));
})();
}
