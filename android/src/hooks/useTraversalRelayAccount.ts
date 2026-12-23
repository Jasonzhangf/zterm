// @policy-table
import { useCallback, useEffect, useState } from 'react';
import type { TraversalRelayClientSettings } from '../lib/bridge-settings';
import { isDagpipeNativeCapable, runDagpipePhase2Relay } from '../lib/dagpipe-native-client';
import {
  migrateTraversalRelayAccountIdentityIfNeeded,
  readTraversalRelayAccountState,
  subscribeTraversalRelayAccountState,
  getDefaultTraversalRelayBaseUrl,
  resolveTraversalRelayBaseUrl,
  traversalRelayLogin,
  traversalRelayRefreshMe,
  traversalRelayRegister,
  writeTraversalRelayAccountState,
  type TraversalRelayAccountState,
} from '../lib/traversal-relay-client';
import { projectOnlineTraversalRelayDaemonDevicesFromAccount } from '../lib/traversal-relay-devices';
import type { TraversalRelayDeviceSnapshot } from '../lib/types';

interface RelayDraftAccount {
  username: string;
  password: string;
  relayBaseUrl: string;
}

function buildFallbackRefreshAccount(
  draft: RelayDraftAccount,
  relaySettings?: TraversalRelayClientSettings,
): TraversalRelayAccountState {
  const relayBaseUrl = resolveTraversalRelayBaseUrl(draft.relayBaseUrl || relaySettings?.relayBaseUrl);
  return {
    username: draft.username.trim(),
    password: draft.password,
    relayBaseUrl,
    accessToken: relaySettings?.accessToken || '',
    user: null,
    deviceId: relaySettings?.deviceId || 'zterm-android',
    deviceName: relaySettings?.deviceName || 'ZTerm Android',
    platform: relaySettings?.platform || 'android',
    devices: [],
    directory: null,
    updatedAt: Date.now(),
    relaySettings,
  };
}

function projectRelayDevicesFromAccountState(account: TraversalRelayAccountState | null) {
  return projectOnlineTraversalRelayDaemonDevicesFromAccount(account);
}

export function useTraversalRelayAccount(initialRelaySettings?: TraversalRelayClientSettings) {
  const [account, setAccount] = useState<TraversalRelayAccountState | null>(() => readTraversalRelayAccountState());
  const [relayStatus, setRelayStatus] = useState('');
  const [relayBusy, setRelayBusy] = useState<'login' | 'register' | 'refresh' | null>(null);
  const [relayDevices, setRelayDevices] = useState<TraversalRelayDeviceSnapshot[]>(() => projectRelayDevicesFromAccountState(account));

  const refreshLocalAccount = useCallback(() => {
    const nextAccount = readTraversalRelayAccountState();
    setAccount(nextAccount);
    setRelayDevices(projectRelayDevicesFromAccountState(nextAccount));
    return nextAccount;
  }, []);

  useEffect(() => {
    refreshLocalAccount();
  }, [refreshLocalAccount, initialRelaySettings?.accessToken, initialRelaySettings?.relayBaseUrl]);

  useEffect(() => {
    migrateTraversalRelayAccountIdentityIfNeeded();
    return subscribeTraversalRelayAccountState((record) => {
      setAccount(record.snapshot);
      setRelayDevices(projectRelayDevicesFromAccountState(record.snapshot));
    });
  }, []);

  const syncRelay = useCallback(async (
    mode: 'login' | 'register' | 'refresh',
    draft: RelayDraftAccount,
    relaySettings?: TraversalRelayClientSettings,
  ) => {
    const baseUrl = mode === 'refresh'
      ? resolveTraversalRelayBaseUrl(draft.relayBaseUrl || relaySettings?.relayBaseUrl)
      : getDefaultTraversalRelayBaseUrl();
    setRelayBusy(mode);
    setRelayStatus(mode === 'register' ? '注册中…' : mode === 'login' ? '登录中…' : '刷新中…');
    try {
      const storedAccount = readTraversalRelayAccountState();
      for (let __policyOnce1 = (isDagpipeNativeCapable()) ? 1 : 0; __policyOnce1-- > 0;) {
        const relayGate = await runDagpipePhase2Relay({
          execution_id: `relay-${mode}`,
          attempt_id: '1',
          inputs: {
            'arc.account_credentials': {
              accountId: mode === 'refresh'
                ? (storedAccount?.username || draft.username).trim()
                : draft.username.trim(),
              authToken: mode === 'refresh'
                ? (relaySettings?.accessToken || storedAccount?.accessToken || '').trim()
                : draft.password,
            },
            'arc.relay_settings': { relayEnabled: true },
            'arc.device_capabilities': {
              deviceId: relaySettings?.deviceId || 'zterm-android',
              platform: 'android',
              routes: ['relay'],
            },
            'arc.route_policy': {
              pathPriority: ['relay'],
            },
          },
        });
        ((!relayGate.ok) ? (() => {
          throw new Error(`DAGpipe relay gate rejected: ${relayGate.error}`);
        })() : undefined);
      }
      for (let __policyOnce2 = (mode === 'register') ? 1 : 0; __policyOnce2-- > 0;) {
        ((!draft.username.trim() || !draft.password.trim()) ? (() => {
          throw new Error('先填写用户名和密码');
        })() : undefined);
        await traversalRelayRegister({
          relayBaseUrl: baseUrl,
          username: draft.username,
          password: draft.password,
        });
      }

      const relayResult = mode === 'refresh'
        ? await traversalRelayRefreshMe(readTraversalRelayAccountState() || buildFallbackRefreshAccount(draft, relaySettings))
        : undefined;

      const nextAccount = mode === 'refresh'
        ? relayResult!.account
        : await traversalRelayLogin({
            relayBaseUrl: baseUrl,
            username: draft.username,
            password: draft.password,
          });

      const nextRelaySettings = mode === 'refresh' ? relayResult!.relaySettings : nextAccount.relaySettings;
      ((!nextRelaySettings) ? (() => {
        throw new Error('relay 控制面返回不完整，缺少 ws/control 信息');
      })() : undefined);

      writeTraversalRelayAccountState(nextAccount);
      setAccount(nextAccount);
      setRelayDevices(projectRelayDevicesFromAccountState(nextAccount));
      setRelayStatus(`已登录 ${nextAccount.user?.username || draft.username} · device=${nextAccount.deviceId}`);
      return {
        account: nextAccount,
        relaySettings: nextRelaySettings,
      };
    } catch (error) {
      setRelayStatus(error instanceof Error ? error.message : String(error));
      return null;
    } finally {
      setRelayBusy(null);
    }
  }, []);

  const logoutRelay = useCallback(() => {
    writeTraversalRelayAccountState(null);
    setAccount(null);
    setRelayDevices([]);
    setRelayStatus('');
    setRelayBusy(null);
  }, []);

  return {
    account,
    relayDevices,
    relayStatus,
    relayBusy,
    refreshLocalAccount,
    syncRelay,
    logoutRelay,
  };
}
