// @policy-table
import type { TraversalRelayDeviceSnapshot } from './types';
import { readTraversalRelayAccountState, type TraversalRelayAccountState } from './traversal-relay-client';
import {
  dedupeRelayDaemonDeviceSnapshots,
  projectRelayDirectoryDeviceSnapshots,
} from './relay-account-directory';
import { readRecentRelayHostConnections } from './relay-host-recent-connection';
import { getBrowserStorage } from './browser-storage';

export function countConnectedTraversalRelayDevices(devices: TraversalRelayDeviceSnapshot[]) {
  return devices.filter((device) => device.daemon.connected || device.client.connected).length;
}

// 服务端目录 lastSeenAt 随 daemon 的 directory-update 定期 publish 刷新；
// 超过该阈值未刷新视为半开残留（网络变化/进程死亡后服务端连接残留），不再判在线。
// 阈值取 publish 间隔（60s）的 15 倍，容忍心跳抖动与客户端时钟偏移。
export const ONLINE_DAEMON_FRESHNESS_MS = 15 * 60_000;

export function isOnlineTraversalRelayDaemonDevice(
  device: TraversalRelayDeviceSnapshot,
  now: number = Date.now(),
  recentConnections?: ReadonlyMap<string, number>,
) {
return (!device.daemon.connected || device.daemon.hostId.trim().length === 0) ? (() => {
    return false;
  })() : (() => {
const lastSeenAt = Date.parse(device.daemon.lastSeenAt || '');
return (!Number.isFinite(lastSeenAt)) ? (() => {
    // 无 lastSeenAt 时保守放行（服务端老记录不判死），避免误杀
    return true;
  })() : (now - lastSeenAt <= ONLINE_DAEMON_FRESHNESS_MS) ? (() => {
    return true;
  })() : (() => {
return Boolean(recentConnections?.has(device.daemon.hostId.trim()));
})();
})();
}

export function listOnlineTraversalRelayDaemonDevices(
  devices: TraversalRelayDeviceSnapshot[],
  now: number = Date.now(),
  recentConnections?: ReadonlyMap<string, number>,
) {
  // 用箭头函数包裹，避免 filter 把 index 传入 isOnline 的 now 参数
  const recent = recentConnections ?? readRecentRelayHostConnections(getBrowserStorage(), now);
  return devices.filter((device) => isOnlineTraversalRelayDaemonDevice(device, now, recent));
}

export function projectOnlineTraversalRelayDaemonDevicesFromAccount(
  account: TraversalRelayAccountState | null | undefined,
  now: number = Date.now(),
  recentConnections?: ReadonlyMap<string, number>,
) {
return (!account) ? (() => {
    return [];
  })() : (() => {
const recent = recentConnections ?? readRecentRelayHostConnections(getBrowserStorage(), now);
const directoryDevices = projectRelayDirectoryDeviceSnapshots(account.directory);
const accountDevices = account.devices || [];
return (directoryDevices.length === 0) ? (() => {
    return listOnlineTraversalRelayDaemonDevices(dedupeRelayDaemonDeviceSnapshots(accountDevices), now, recent);
  })() : (() => {
const directoryByDeviceId = new Map(directoryDevices.map((device) => [device.deviceId, device]));
const merged = [...directoryDevices];
__policyT1: for (const accountDevice of accountDevices) {
    for (let __policyOnce1 = (!isOnlineTraversalRelayDaemonDevice(accountDevice, now, recent)) ? 1 : 0; __policyOnce1-- > 0;) {
      continue __policyT1;
    }
    const directoryDevice = directoryByDeviceId.get(accountDevice.deviceId);
    for (let __policyOnce2 = (directoryDevice?.daemon.hostId.trim()) ? 1 : 0; __policyOnce2-- > 0;) {
      continue __policyT1;
    }
    for (let __policyOnce3 = (!directoryDevice) ? 1 : 0; __policyOnce3-- > 0;) {
      merged.push(accountDevice);
      continue __policyT1;
    }
    const liveDirectoryDevice = directoryDevice!;
    const index = merged.indexOf(liveDirectoryDevice);
    ((index >= 0) ? (() => {
      merged[index] = accountDevice;
    })() : undefined);
  }
return listOnlineTraversalRelayDaemonDevices(dedupeRelayDaemonDeviceSnapshots(merged), now, recent);
})();
})();
}

export function readOnlineTraversalRelayDaemonDevices() {
  const account = readTraversalRelayAccountState();
  return projectOnlineTraversalRelayDaemonDevicesFromAccount(account);
}
