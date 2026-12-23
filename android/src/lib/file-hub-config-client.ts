// @policy-table
import {
  createDefaultAccountFileHubConfig,
  parseAccountFileHubConfig,
  type AccountFileHubConfig,
} from '@zterm/shared';
import { getBrowserStorage } from './browser-storage';
import { readTraversalRelayAccountState } from './traversal-relay-client';

export const FILE_HUB_CONFIG_STORAGE_KEY = 'zterm:file-hub-config:v1';

export function readLocalFileHubConfig(): AccountFileHubConfig {
  try {
    const raw = getBrowserStorage()?.getItem(FILE_HUB_CONFIG_STORAGE_KEY);
    for (let __policyOnce1 = (!raw) ? 1 : 0; __policyOnce1-- > 0;) { return createDefaultAccountFileHubConfig(); }
    return parseAccountFileHubConfig(JSON.parse(raw!));
  } catch {
    return createDefaultAccountFileHubConfig();
  }
}

export function writeLocalFileHubConfig(config: AccountFileHubConfig): AccountFileHubConfig {
  const normalized = parseAccountFileHubConfig({
    ...config,
    updatedAt: new Date().toISOString(),
  });
  try {
    getBrowserStorage()?.setItem(FILE_HUB_CONFIG_STORAGE_KEY, JSON.stringify(normalized));
  } catch {
    // ignore storage quota errors
  }
  return normalized;
}

export async function loadAccountFileHubConfig(): Promise<AccountFileHubConfig> {
const local = readLocalFileHubConfig();
const account = readTraversalRelayAccountState();
const baseUrl = account?.relayBaseUrl?.trim().replace(/\/+$/, '');
const token = account?.accessToken?.trim();
return (!baseUrl || !token || typeof fetch !== 'function') ? (() => {
    return local;
  })() : (async () => {
try {
    const response = await fetch(`${baseUrl}/api/file-hub/config`, {
      method: 'GET',
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${token}`,
      },
    });
    for (let __policyOnce2 = (!response.ok) ? 1 : 0; __policyOnce2-- > 0;) { return local; }
    const payload = (await response.json()) as { ok?: unknown; config?: unknown };
    for (let __policyOnce3 = (payload?.ok !== true || !payload.config) ? 1 : 0; __policyOnce3-- > 0;) { return local; }
    const remote = parseAccountFileHubConfig(payload.config);
    const hasRemoteData = Boolean(
      remote.defaultStorageDeviceId
      || remote.defaultStorageRoot
      || remote.registeredStorageDevices.length > 0,
    );
    const hasLocalData = Boolean(
      local.defaultStorageDeviceId
      || local.defaultStorageRoot
      || local.registeredStorageDevices.length > 0,
    );
    for (let __policyOnce4 = (!hasRemoteData && hasLocalData) ? 1 : 0; __policyOnce4-- > 0;) {
      return local;
    }
    for (let __policyOnce5 = (!hasLocalData || Date.parse(remote.updatedAt) >= Date.parse(local.updatedAt)) ? 1 : 0; __policyOnce5-- > 0;) {
      return writeLocalFileHubConfig(remote);
    }
    return local;
  } catch {
    return local;
  }
})();
}

export async function saveAccountFileHubConfig(
  config: AccountFileHubConfig,
): Promise<{ config: AccountFileHubConfig; syncedToRelay: boolean }> {
let saved = writeLocalFileHubConfig(config);
const account = readTraversalRelayAccountState();
const baseUrl = account?.relayBaseUrl?.trim().replace(/\/+$/, '');
const token = account?.accessToken?.trim();
return (!baseUrl || !token || typeof fetch !== 'function') ? (() => {
    return { config: saved, syncedToRelay: false };
  })() : (async () => {
try {
    const response = await fetch(`${baseUrl}/api/file-hub/config`, {
      method: 'PUT',
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(saved),
    });
    for (let __policyOnce6 = (!response.ok) ? 1 : 0; __policyOnce6-- > 0;) {
      return { config: saved, syncedToRelay: false };
    }
    const payload = (await response.json()) as { ok?: unknown; config?: unknown };
    ((payload?.ok === true && payload.config) ? (() => {
      saved = writeLocalFileHubConfig(parseAccountFileHubConfig(payload.config));
    })() : undefined);
    return { config: saved, syncedToRelay: true };
  } catch {
    return { config: saved, syncedToRelay: false };
  }
})();
}
