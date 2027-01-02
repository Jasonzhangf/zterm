import { useCallback, useEffect, useRef, useState } from 'react';
import type { BridgeSettings, TraversalRelayClientSettings } from '../lib/bridge-settings';
import { applyTraversalRelaySettings } from '../lib/traversal-relay-client';
import {
  connectTraversalRelayDevicesStream,
  readTraversalRelayAccountState,
  subscribeTraversalRelayAccountState,
  sendTraversalRelayClientDebugLogs,
  sendTraversalRelayClientDebugSnapshot,
  traversalRelayRefreshMe,
  writeTraversalRelayAccountState,
  type TraversalRelayAccountState,
} from '../lib/traversal-relay-client';
import { collectClientDebugSnapshot } from '../lib/client-debug-snapshot';
import {
  projectRelayDirectoryDeviceSnapshots,
  type RelayAccountDirectory,
} from '../lib/relay-account-directory';
import {
  areTraversalRelaySettingsEqual,
  createRelayDeviceStreamRuntime,
} from '../lib/relay-device-stream-runtime';
import { runtimeDebug } from '../lib/runtime-debug';
import {
  flushClientFailureTelemetry,
  registerClientFailureTelemetryRuntime,
  startForegroundResumeTelemetryObserver,
} from '../lib/client-failure-telemetry';
import { APP_VERSION } from '../lib/app-version';
import { getBrowserStorage } from '../lib/browser-storage';
import {
  subscribeNativeForegroundResume,
  subscribeNativeNetworkChange,
} from '../lib/native-lifecycle-channel';
import { projectOnlineTraversalRelayDaemonDevicesFromAccount } from '../lib/traversal-relay-devices';
import type { TraversalRelayDeviceSnapshot } from '../lib/types';
import { defaultClientControlDirectoryRuntime } from '../lib/client-control-directory-runtime';
import {
  isDagpipeNativeCapable,
  runDagpipePhase7Debug,
} from '../lib/dagpipe-native-client';
import type { BridgeSettingsWriteResult } from '@zterm/shared';

type SetBridgeSettings = (
  next: BridgeSettings | ((current: BridgeSettings) => BridgeSettings),
) => BridgeSettingsWriteResult;

function projectRelayDevicesFromAccountState(account: TraversalRelayAccountState | null | undefined) {
  return projectOnlineTraversalRelayDaemonDevicesFromAccount(account);
}

async function assertPhase7DebugAllowed() {
return (!isDagpipeNativeCapable()) ? undefined : (async () => {
const gate = await runDagpipePhase7Debug({
    execution_id: 'relay-debug-request',
    attempt_id: '1',
    inputs: {
      'arc.debug_sample_request': { sample: 'relay-debug-request' },
      'arc.debug_policy': { allowDebug: true },
    },
  });
if ((!gate.ok)) throw new Error(gate.error);
return undefined;
})();
}

export function useRelayDeviceStream(options: {
  bridgeSettings: BridgeSettings;
  setBridgeSettings: SetBridgeSettings;
  onPersistenceError?: (error: unknown) => void;
  onAuthenticationInvalidated?: (reason: string) => void;
}) {
  const [relayDevices, setRelayDevices] = useState<TraversalRelayDeviceSnapshot[]>(() => (
    projectRelayDevicesFromAccountState(readTraversalRelayAccountState())
  ));
  const runtimeRef = useRef<ReturnType<typeof createRelayDeviceStreamRuntime> | null>(null);
  const setBridgeSettingsRef = useRef<SetBridgeSettings>(options.setBridgeSettings);
  const onPersistenceErrorRef = useRef(options.onPersistenceError);
  const onAuthenticationInvalidatedRef = useRef(options.onAuthenticationInvalidated);
  const refreshControlDirectory = useCallback((reason: string) => (
    runtimeRef.current?.refreshNow(reason) || Promise.resolve(false)
  ), []);

  useEffect(() => {
    setBridgeSettingsRef.current = options.setBridgeSettings;
    onPersistenceErrorRef.current = options.onPersistenceError;
    onAuthenticationInvalidatedRef.current = options.onAuthenticationInvalidated;
  }, [options.onAuthenticationInvalidated, options.onPersistenceError, options.setBridgeSettings]);

  const persistBridgeSettings = useCallback((next: Parameters<SetBridgeSettings>[0]) => {
    const result = setBridgeSettingsRef.current(next);
        if ((!result || !result.ok)) onPersistenceErrorRef.current?.(
        result?.error || new Error('桥接设置持久化未返回结果'),
      );
    return result;
  }, []);

  useEffect(() => {
    let lastHandledGen = -1;
    const syncSnapshot = (gen?: number, publishedSnapshot?: TraversalRelayAccountState | null) => {
if ((gen !== undefined)) {
        const liveGen = gen!;
        if ((liveGen <= lastHandledGen)) { return; }
        lastHandledGen = liveGen;
      }
const next = publishedSnapshot !== undefined
        ? publishedSnapshot
        : readTraversalRelayAccountState();
setRelayDevices(projectRelayDevicesFromAccountState(next));
const nextRelay = next?.relaySettings;
if ((!nextRelay)) return undefined;
if ((areTraversalRelaySettingsEqual(options.bridgeSettings.traversalRelay, nextRelay))) return undefined;
persistBridgeSettings((current) => (
        areTraversalRelaySettingsEqual(current.traversalRelay, nextRelay)
          ? current
          : applyTraversalRelaySettings(current, nextRelay)
      ));
return undefined;
};
    syncSnapshot();
    return subscribeTraversalRelayAccountState((rec) => syncSnapshot(rec.generation, rec.snapshot));
  }, [options.bridgeSettings.traversalRelay, persistBridgeSettings]);

  useEffect(() => {
    const runtime = createRelayDeviceStreamRuntime({
      readEnabledAccount: () => {
const account = readTraversalRelayAccountState();
return (!options.bridgeSettings.traversalRelay?.accessToken || !account?.accessToken || !account.relayBaseUrl) ? (null) : (account);
},
      refreshAccount: async (account) => {
if ((!account)) throw new Error('relay account missing or disabled');
return traversalRelayRefreshMe(account as TraversalRelayAccountState);
},
      projectDevicesFromAccount: (account) => projectRelayDevicesFromAccountState(
        account as TraversalRelayAccountState | null | undefined,
      ),
      connectDevicesStream: (streamOptions) => connectTraversalRelayDevicesStream({
        account: streamOptions.account as TraversalRelayAccountState,
        onOpen: () => {
          void flushClientFailureTelemetry({ reason: 'relay-stream-open', force: true });
          streamOptions.onOpen?.();
        },
        onDevices: (devices) => {
          streamOptions.onDevices?.(devices);
        },
        onDirectory: (directory) => {
          streamOptions.onDirectory?.(directory);
        },
        onError: streamOptions.onError,
        onClose: streamOptions.onClose,
        onDebugRequest: streamOptions.onDebugRequest,
        onControlPong: streamOptions.onControlPong,
      }),
      projectDirectoryDevices: (directory) => projectRelayDirectoryDeviceSnapshots(
        directory as RelayAccountDirectory | null | undefined,
      ),
      setDevices: setRelayDevices,
      publishDirectoryTruth: (devices, state, relaySettings) => {
if ((state === 'confirmed')) {
defaultClientControlDirectoryRuntime.replaceFromDevices(devices, relaySettings);
return;
}
defaultClientControlDirectoryRuntime.markUnconfirmed();
return undefined;
},
      applyRelaySettings: (settings: TraversalRelayClientSettings) => {
        persistBridgeSettings((current) => (
          areTraversalRelaySettingsEqual(current.traversalRelay, settings)
            ? current
            : applyTraversalRelaySettings(current, settings)
        ));
      },
      invalidateAuthentication: (reason) => {
        runtimeDebug('relay.account.invalidated', { reason });
        writeTraversalRelayAccountState(null);
        setRelayDevices([]);
        defaultClientControlDirectoryRuntime.clear();
        persistBridgeSettings((current) => (
          current.traversalRelay
            ? applyTraversalRelaySettings(current, undefined)
            : current
        ));
        onAuthenticationInvalidatedRef.current?.(reason);
      },
      runtimeDebug: (event, payload) => {
        runtimeDebug(event, payload || {});
      },
      onDebugRequest: (payload, liveSocket, account) => {
        const typedAccount = account as TraversalRelayAccountState;
        void (async () => {
          try {
            await assertPhase7DebugAllowed();
                        if ((payload.includeSnapshot !== false)) sendTraversalRelayClientDebugSnapshot({
                socket: liveSocket,
                account: typedAccount,
                requestId: payload.requestId,
                reason: payload.reason || 'remote-request',
                snapshot: collectClientDebugSnapshot({
                  requestId: payload.requestId || null,
                  reason: payload.reason || null,
                }),
              });
                        if ((payload.includeLogs !== false)) sendTraversalRelayClientDebugLogs({
                socket: liveSocket,
                account: typedAccount,
                limit: payload.logLimit || 120,
              });
          } catch (error) {
            console.warn('[relay-device-stream] Phase7 debug gate blocked remote debug request:', error);
          }
        })();
      },
    });

    runtimeRef.current = runtime;
    runtime.start();
    return () => {
      // Stop invalidates the generation before socket close callbacks run, so
      // cleanup must explicitly revoke the last confirmed directory snapshot.
      defaultClientControlDirectoryRuntime.markUnconfirmed();
      runtime.stop('app relay runtime disposed');
            if ((runtimeRef.current === runtime)) runtimeRef.current = null;
    };
  }, [
    options.bridgeSettings.traversalRelay?.accessToken,
    options.bridgeSettings.traversalRelay?.relayBaseUrl,
    persistBridgeSettings,
  ]);

  useEffect(() => {
    registerClientFailureTelemetryRuntime({
      readRelayAccount: () => {
        const account = readTraversalRelayAccountState();
        if (!account) return null;
        return {
          relayBaseUrl: account.relayBaseUrl,
          accessToken: account.accessToken,
          deviceId: account.deviceId,
          deviceName: account.deviceName,
          platform: account.platform,
        };
      },
      readAppVersion: () => APP_VERSION,
      readStorage: getBrowserStorage,
    });
    const stopResumeObserver = startForegroundResumeTelemetryObserver();
    const triggerFlush = () => {
      void flushClientFailureTelemetry({ reason: 'connectivity-restored', force: true });
    };
    const unsubNet = subscribeNativeNetworkChange(triggerFlush);
    const unsubFg = subscribeNativeForegroundResume(triggerFlush);
    if (typeof window !== 'undefined') {
      window.addEventListener('online', triggerFlush);
    }
    return () => {
      stopResumeObserver();
      unsubNet();
      unsubFg();
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', triggerFlush);
      }
      registerClientFailureTelemetryRuntime(null);
    };
  }, []);

  return {
    relayDevices,
    refreshControlDirectory,
  };
}
