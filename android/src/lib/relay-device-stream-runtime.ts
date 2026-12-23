// @policy-table
import type { TraversalRelayClientSettings } from './bridge-settings';
import type { TraversalRelayDeviceSnapshot } from './types';
import { dedupeRelayDaemonDeviceSnapshots } from './relay-account-directory';
import { listOnlineTraversalRelayDaemonDevices } from './traversal-relay-devices';
import { isTraversalRelayAuthenticationError } from './traversal-relay-client';

export const RELAY_DEVICE_STREAM_RECONNECT_BASE_DELAY_MS = 300;
export const RELAY_DEVICE_STREAM_RECONNECT_MAX_DELAY_MS = 5000;
export const RELAY_DEVICE_STREAM_HEARTBEAT_INTERVAL_MS = 30_000;
export const RELAY_DEVICE_STREAM_HEARTBEAT_MAX_MISSES = 3;
export const RELAY_DEVICE_STREAM_FOREGROUND_PING_TIMEOUT_MS = 2_000;

const TRAVERSAL_RELAY_SETTING_COMPARE_KEYS = [
  'relayBaseUrl',
  'accessToken',
  'userId',
  'username',
  'deviceId',
  'deviceName',
  'platform',
  'wsDevicesUrl',
  'wsHostUrl',
  'wsClientUrl',
  'turnUrl',
  'turnUsername',
  'turnCredential',
] as const satisfies readonly (keyof TraversalRelayClientSettings)[];

export function computeRelayDeviceStreamReconnectDelay(attempt: number) {
  return Math.min(
    RELAY_DEVICE_STREAM_RECONNECT_MAX_DELAY_MS,
    RELAY_DEVICE_STREAM_RECONNECT_BASE_DELAY_MS * 2 ** Math.max(0, attempt),
  );
}

export function areTraversalRelaySettingsEqual(
  current: TraversalRelayClientSettings | undefined,
  next: TraversalRelayClientSettings | undefined,
) {
return (!current || !next) ? (() => {
    return current === next;
  })() : (() => {
return TRAVERSAL_RELAY_SETTING_COMPARE_KEYS.every((key) => current[key] === next[key]);
})();
}

export function hasRelayDirectoryTruth(device: TraversalRelayDeviceSnapshot) {
  return (device.daemon.endpoints?.length || 0) > 0
    || (device.daemon.sessions?.length || 0) > 0;
}

export function listRelayDirectoryTruthDevices(devices: TraversalRelayDeviceSnapshot[]) {
  return devices.filter(hasRelayDirectoryTruth);
}

export function mergeRelayPresenceWithDirectoryTruth(
  devices: TraversalRelayDeviceSnapshot[],
  directoryTruthDevices: TraversalRelayDeviceSnapshot[],
) {
  const directoryByDeviceId = new Map(
    directoryTruthDevices.map((device) => [device.deviceId, device]),
  );
  const directoryByHostId = new Map(
    directoryTruthDevices
      .filter((device) => device.daemon.hostId.trim())
      .map((device) => [device.daemon.hostId, device]),
  );

  const mergedDevices = listOnlineTraversalRelayDaemonDevices(devices).map((device) => {
const directoryDevice = directoryByDeviceId.get(device.deviceId)
      || directoryByHostId.get(device.daemon.hostId);
return (!directoryDevice) ? (() => {
      return device;
    })() : (() => {
return {
      ...directoryDevice,
      ...device,
      daemon: {
        ...directoryDevice.daemon,
        ...device.daemon,
        endpoints: directoryDevice.daemon.endpoints,
        sessions: directoryDevice.daemon.sessions,
      },
    };
})();
});
  return dedupeRelayDaemonDeviceSnapshots(mergedDevices);
}

export interface RelayDeviceStreamRuntimeDeps {
  readEnabledAccount: () => unknown | null;
  refreshAccount: (account: unknown) => Promise<{
    account: unknown;
    relaySettings?: TraversalRelayClientSettings | null;
  }>;
  projectDevicesFromAccount: (account: unknown | null | undefined) => TraversalRelayDeviceSnapshot[];
  connectDevicesStream: (options: {
    account: unknown;
    onOpen?: () => void;
    onDevices?: (devices: TraversalRelayDeviceSnapshot[]) => void;
    onDirectory?: (directory: unknown) => void;
    onControlPong?: (payload: { sentAt?: number; receivedAt?: number }) => void;
    onError?: (message: string) => void;
    onClose?: (event: CloseEvent) => void;
    onDebugRequest?: (payload: {
      requestId?: string;
      reason?: string;
      includeSnapshot?: boolean;
      includeLogs?: boolean;
      logLimit?: number;
    }, socket: WebSocket) => void;
  }) => WebSocket;
  projectDirectoryDevices: (directory: unknown) => TraversalRelayDeviceSnapshot[];
  setDevices: (
    next:
      | TraversalRelayDeviceSnapshot[]
      | ((current: TraversalRelayDeviceSnapshot[]) => TraversalRelayDeviceSnapshot[]),
  ) => void;
  publishDirectoryTruth?: (
    devices: TraversalRelayDeviceSnapshot[],
    state: 'cached' | 'confirmed' | 'disconnected' | 'disabled',
    relaySettings?: TraversalRelayClientSettings,
  ) => void;
  applyRelaySettings?: (settings: TraversalRelayClientSettings) => void;
  invalidateAuthentication?: (reason: string) => void;
  runtimeDebug?: (event: string, payload?: Record<string, unknown>) => void;
  onDebugRequest?: (payload: {
    requestId?: string;
    reason?: string;
    includeSnapshot?: boolean;
    includeLogs?: boolean;
    logLimit?: number;
  }, socket: WebSocket, account: unknown) => void;
  setTimeoutFn?: (handler: () => void, delayMs: number) => number;
  clearTimeoutFn?: (timerId: number) => void;
}

export function createRelayDeviceStreamRuntime(deps: RelayDeviceStreamRuntimeDeps) {
  let disposed = false;
  let generation = 0;
  let reconnectAttempt = 0;
  let reconnectTimer: number | null = null;
  let heartbeatTimer: number | null = null;
  let foregroundPingTimer: number | null = null;
  let socket: WebSocket | null = null;
  let directoryTruthDevices: TraversalRelayDeviceSnapshot[] = [];
  let confirmedRelaySettings: TraversalRelayClientSettings | undefined;
  let lastControlPongAt = 0;
  let lastObservedControlPongAt = 0;
  let consecutiveHeartbeatMisses = 0;
  let heartbeatFailureFinalized = false;
  let controlRefreshPromise: {
    generation: number;
    promise: Promise<{
      account: unknown;
      relaySettings?: TraversalRelayClientSettings | null;
    } | null>;
  } | null = null;

  const setTimeoutFn = deps.setTimeoutFn || ((handler, delayMs) => globalThis.setTimeout(handler, delayMs) as unknown as number);
  const clearTimeoutFn = deps.clearTimeoutFn || ((timerId) => {
    globalThis.clearTimeout(timerId as unknown as ReturnType<typeof globalThis.setTimeout>);
  });

  const clearReconnectTimer = () => {
return (reconnectTimer === null) ? (() => {
      return;
    })() : (() => {
clearTimeoutFn(reconnectTimer);
reconnectTimer = null;
})();
};

  const clearHeartbeatTimer = () => {
return (heartbeatTimer === null) ? (() => {
      return;
    })() : (() => {
clearTimeoutFn(heartbeatTimer);
heartbeatTimer = null;
})();
};

  const clearForegroundPingTimer = () => {
return (foregroundPingTimer === null) ? (() => {
      return;
    })() : (() => {
clearTimeoutFn(foregroundPingTimer);
foregroundPingTimer = null;
})();
};

  const replaceDirectoryTruth = (
    devices: TraversalRelayDeviceSnapshot[],
    state: 'cached' | 'confirmed' | 'disconnected' | 'disabled',
    relaySettings?: TraversalRelayClientSettings,
  ) => {
    directoryTruthDevices = listRelayDirectoryTruthDevices(devices);
    ((relaySettings) ? (() => {
      confirmedRelaySettings = relaySettings;
    })() : undefined);
    deps.publishDirectoryTruth?.(directoryTruthDevices, state, confirmedRelaySettings);
  };

  const refreshControlDirectory = (refreshGeneration: number) => {
return (disposed || generation !== refreshGeneration) ? (() => {
      return Promise.resolve(null);
    })() : (controlRefreshPromise?.generation === refreshGeneration) ? (() => {
      return controlRefreshPromise.promise;
    })() : (() => {
const account = deps.readEnabledAccount();
return (!account) ? (() => {
      return Promise.resolve(null);
    })() : (() => {
const refreshPromise = deps.refreshAccount(account).then((refreshed) => {
return (disposed || generation !== refreshGeneration) ? (() => {
        return null;
      })() : (() => {
const nextRelay = refreshed.relaySettings
        || (refreshed.account as { relaySettings?: TraversalRelayClientSettings | null } | null | undefined)?.relaySettings
        || null;
return (!nextRelay) ? (() => {
        throw new Error('relay control payload missing ws/control settings');
      })() : (() => {
const refreshedDevices = deps.projectDevicesFromAccount(refreshed.account);
replaceDirectoryTruth(refreshedDevices, 'confirmed', nextRelay);
deps.setDevices(refreshedDevices);
deps.applyRelaySettings?.(nextRelay);
return refreshed;
})();
})();
}).finally(() => {
      ((controlRefreshPromise?.promise === refreshPromise) ? (() => {
        controlRefreshPromise = null;
      })() : undefined);
    });
controlRefreshPromise = {
      generation: refreshGeneration,
      promise: refreshPromise,
    };
return refreshPromise;
})();
})();
};

  const handleControlRefreshFailure = (error: unknown, schedule: boolean) => {
const message = error instanceof Error ? error.message : String(error);
return (isTraversalRelayAuthenticationError(error)) ? (() => {
      directoryTruthDevices = [];
      confirmedRelaySettings = undefined;
      deps.setDevices([]);
      deps.publishDirectoryTruth?.([], 'disabled');
      deps.runtimeDebug?.('relay.device-stream.auth.invalid', { reason: message });
      deps.invalidateAuthentication?.(message);
      return;
    })() : (() => {
deps.runtimeDebug?.('relay.device-stream.account-refresh.error', { message });
((schedule) ? (() => {
      scheduleReconnect(message);
    })() : undefined);
})();
};

  const scheduleReconnect = (reason: string) => {
return (disposed || reconnectTimer !== null) ? (() => {
      return;
    })() : (() => {
const delayMs = computeRelayDeviceStreamReconnectDelay(reconnectAttempt);
reconnectAttempt += 1;
deps.runtimeDebug?.('relay.device-stream.reconnect.scheduled', {
      reason,
      delayMs,
      attempt: reconnectAttempt,
    });
reconnectTimer = setTimeoutFn(() => {
      reconnectTimer = null;
      openDeviceStream();
    }, delayMs);
})();
};

  const closeCurrentSocketForHeartbeatFailure = (liveSocket: WebSocket, generationAtSchedule: number) => {
return (heartbeatFailureFinalized) ? (() => {
      return;
    })() : (() => {
heartbeatFailureFinalized = true;
clearHeartbeatTimer();
clearForegroundPingTimer();
deps.runtimeDebug?.('relay.device-stream.heartbeat.timeout', {
      misses: consecutiveHeartbeatMisses,
      intervalMs: RELAY_DEVICE_STREAM_HEARTBEAT_INTERVAL_MS,
    });
return (disposed || generation !== generationAtSchedule || socket !== liveSocket) ? (() => {
      return;
    })() : (() => {
((liveSocket.readyState < WebSocket.CLOSING) ? (() => {
      liveSocket.close(4000, 'relay device stream heartbeat timeout');
    })() : undefined);
})();
})();
};

  const scheduleHeartbeat = (liveSocket: WebSocket, generationAtSchedule: number) => {
    clearHeartbeatTimer();
    heartbeatTimer = setTimeoutFn(() => {
heartbeatTimer = null;
return (disposed || generation !== generationAtSchedule || socket !== liveSocket) ? (() => {
        return;
      })() : (liveSocket.readyState !== WebSocket.OPEN) ? (() => {
        scheduleHeartbeat(liveSocket, generationAtSchedule);
        return;
      })() : (() => {
((lastControlPongAt > lastObservedControlPongAt) ? (() => {
        lastObservedControlPongAt = lastControlPongAt;
        consecutiveHeartbeatMisses = 0;
      })() : (() => {
        consecutiveHeartbeatMisses += 1;
      })());
return (consecutiveHeartbeatMisses >= RELAY_DEVICE_STREAM_HEARTBEAT_MAX_MISSES) ? (() => {
        closeCurrentSocketForHeartbeatFailure(liveSocket, generationAtSchedule);
        return;
      })() : (() => {
try {
        liveSocket.send(JSON.stringify({
          type: 'control-ping',
          payload: { sentAt: Date.now() },
        }));
      } catch (error) {
        deps.runtimeDebug?.('relay.device-stream.heartbeat.send-failed', {
          message: error instanceof Error ? error.message : String(error),
        });
        closeCurrentSocketForHeartbeatFailure(liveSocket, generationAtSchedule);
        return;
      }
scheduleHeartbeat(liveSocket, generationAtSchedule);
})();
})();
}, RELAY_DEVICE_STREAM_HEARTBEAT_INTERVAL_MS);
  };

  const openDeviceStream = () => {
return (disposed) ? (() => {
      return;
    })() : (() => {
const openGeneration = generation;
void refreshControlDirectory(openGeneration).then((refreshed) => {
return (!refreshed) ? (() => {
        return;
      })() : (disposed || generation !== openGeneration) ? (() => {
        return;
      })() : (() => {
const nextSocket = deps.connectDevicesStream({
        account: refreshed.account,
        onOpen: () => {
return (disposed || generation !== openGeneration || socket !== nextSocket) ? (() => {
            return;
          })() : (() => {
reconnectAttempt = 0;
lastControlPongAt = Date.now();
lastObservedControlPongAt = lastControlPongAt;
consecutiveHeartbeatMisses = 0;
heartbeatFailureFinalized = false;
scheduleHeartbeat(nextSocket, openGeneration);
const deviceId = (refreshed.account as { deviceId?: string } | null | undefined)?.deviceId;
deps.runtimeDebug?.('relay.device-stream.open', { deviceId: deviceId || null });
})();
},
        onDevices: (devices) => {
return (disposed || generation !== openGeneration || socket !== nextSocket) ? (() => {
            return;
          })() : (() => {
deps.setDevices((current) => {
            const currentDirectoryTruth = directoryTruthDevices.length > 0
              ? directoryTruthDevices
              : listRelayDirectoryTruthDevices(current);
            const merged = mergeRelayPresenceWithDirectoryTruth(devices, currentDirectoryTruth);
            const nextDirectoryTruth = listRelayDirectoryTruthDevices(merged);
            ((nextDirectoryTruth.length > 0) ? (() => {
              directoryTruthDevices = nextDirectoryTruth;
            })() : undefined);
            return merged;
          });
})();
},
        onDirectory: (directory) => {
return (disposed || generation !== openGeneration || socket !== nextSocket) ? (() => {
            return;
          })() : (() => {
const directoryDevices = deps.projectDirectoryDevices(directory);
const onlineDirectoryDevices = listOnlineTraversalRelayDaemonDevices(directoryDevices);
replaceDirectoryTruth(onlineDirectoryDevices, 'confirmed');
deps.setDevices(onlineDirectoryDevices);
})();
},
        onControlPong: () => {
return (disposed || generation !== openGeneration || socket !== nextSocket) ? (() => {
            return;
          })() : (() => {
clearForegroundPingTimer();
lastControlPongAt = Date.now();
})();
},
        onError: (message) => {
          deps.runtimeDebug?.('relay.device-stream.error', { message });
        },
        onClose: (event) => {
return (disposed || generation !== openGeneration || socket !== nextSocket) ? (() => {
            deps.runtimeDebug?.('relay.device-stream.close.stale', {
              code: event.code,
              reason: event.reason || null,
              generation: openGeneration,
              currentGeneration: generation,
            });
            return;
          })() : (() => {
clearHeartbeatTimer();
clearForegroundPingTimer();
socket = null;
const reason = event.reason || `relay device stream closed: ${event.code}`;
return (event.code === 4001) ? (() => {
            directoryTruthDevices = [];
            confirmedRelaySettings = undefined;
            deps.setDevices([]);
            deps.publishDirectoryTruth?.([], 'disabled');
            deps.runtimeDebug?.('relay.device-stream.auth.invalid', { code: event.code, reason });
            deps.invalidateAuthentication?.(reason);
            return;
          })() : (() => {
deps.publishDirectoryTruth?.(directoryTruthDevices, 'disconnected');
deps.runtimeDebug?.('relay.device-stream.close', { code: event.code, reason });
scheduleReconnect(reason);
})();
})();
},
        onDebugRequest: (payload, liveSocket) => {
          deps.runtimeDebug?.('relay.device-stream.debug-request', {
            requestId: payload.requestId || null,
            reason: payload.reason || null,
            includeSnapshot: payload.includeSnapshot !== false,
            includeLogs: payload.includeLogs !== false,
            logLimit: payload.logLimit || null,
          });
          deps.onDebugRequest?.(payload, liveSocket, refreshed.account);
        },
      });
socket = nextSocket;
})();
}).catch((error) => {
return (disposed || generation !== openGeneration) ? (() => {
        return;
      })() : (() => {
handleControlRefreshFailure(error, true);
})();
});
})();
};

  return {
    start() {
disposed = false;
generation += 1;
reconnectAttempt = 0;
clearReconnectTimer();
clearHeartbeatTimer();
clearForegroundPingTimer();
((socket) ? (() => {
        try {
          socket.close(1000, 'relay device stream restart');
        } catch {
          // ignore close races while restarting
        }
        socket = null;
      })() : undefined);
const account = deps.readEnabledAccount();
return (!account) ? (() => {
        replaceDirectoryTruth([], 'disabled');
        deps.setDevices([]);
        return;
      })() : (() => {
const initialDevices = deps.projectDevicesFromAccount(account);
replaceDirectoryTruth(initialDevices, 'cached');
deps.setDevices(initialDevices);
openDeviceStream();
})();
},

    stop(reason = 'relay device stream disposed') {
disposed = true;
generation += 1;
clearReconnectTimer();
clearHeartbeatTimer();
clearForegroundPingTimer();
return (!socket) ? (() => {
        return;
      })() : (() => {
try {
        socket.close(1000, reason);
      } catch {
        // ignore dispose close races
      }
socket = null;
})();
},

    getSocket() {
      return socket;
    },

    getDirectoryTruthDevices() {
      return directoryTruthDevices;
    },

    refreshNow(reason = 'explicit') {
return (disposed) ? (() => {
        return Promise.resolve(false);
      })() : (() => {
const refreshGeneration = generation;
deps.runtimeDebug?.('relay.device-stream.control-refresh.requested', { reason });
deps.publishDirectoryTruth?.(directoryTruthDevices, 'disconnected', confirmedRelaySettings);
const liveSocket = socket;
((liveSocket && liveSocket.readyState === WebSocket.OPEN) ? (() => {
        clearForegroundPingTimer();
        try {
          liveSocket.send(JSON.stringify({
            type: 'control-ping',
            payload: { sentAt: Date.now() },
          }));
          foregroundPingTimer = setTimeoutFn(() => {
foregroundPingTimer = null;
return (disposed || generation !== refreshGeneration || socket !== liveSocket) ? (() => {
              return;
            })() : (() => {
closeCurrentSocketForHeartbeatFailure(liveSocket, refreshGeneration);
})();
}, RELAY_DEVICE_STREAM_FOREGROUND_PING_TIMEOUT_MS);
        } catch (error) {
          deps.runtimeDebug?.('relay.device-stream.foreground-ping.send-failed', {
            message: error instanceof Error ? error.message : String(error),
          });
          closeCurrentSocketForHeartbeatFailure(liveSocket, refreshGeneration);
        }
      })() : undefined);
return refreshControlDirectory(refreshGeneration)
        .then((refreshed) => Boolean(refreshed))
        .catch((error) => {
return (disposed || generation !== refreshGeneration) ? (() => {
            return false;
          })() : (() => {
handleControlRefreshFailure(error, false);
return false;
})();
});
})();
},

    replaceDirectoryTruthFromDevices(devices: TraversalRelayDeviceSnapshot[]) {
      replaceDirectoryTruth(devices, 'confirmed');
    },
  };
}
