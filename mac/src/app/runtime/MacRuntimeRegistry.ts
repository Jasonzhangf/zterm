// @policy-table
import { useSyncExternalStore } from 'react';
import { buildEmptyScheduleState } from '@zterm/shared';
import type { EditableHost, Host } from '@zterm/shared';
import { createIdleConnectionState } from '../../lib/bridge-transport';
import { createTerminalBufferStore } from '../../lib/terminal-buffer-store';
import {
  createTerminalRuntime,
  type TerminalRuntimeController,
  type TerminalRuntimeState,
  type TerminalRuntimeViewState,
} from '../../lib/terminal-runtime';
import type { MacRuntimeKey } from '../workspace/workspace-store';

export type MacRuntimeEnsureTarget =
  | {
      kind: 'remote';
      runtimeKey: MacRuntimeKey;
      target: EditableHost | Host;
      connectionPlane?: 'terminal' | 'control-only';
    }
  | {
      kind: 'local-tmux';
      runtimeKey: MacRuntimeKey;
      sessionName: string;
      title?: string;
    };

export type MacRuntimeFactory = () => TerminalRuntimeController;

export interface MacRuntimeEnsureOptions {
  connect?: boolean;
}

export interface MacRuntimeRegistry {
  ensureRuntime(target: MacRuntimeEnsureTarget, options?: MacRuntimeEnsureOptions): TerminalRuntimeController;
  getRuntime(runtimeKey: MacRuntimeKey | string | null | undefined): TerminalRuntimeController | null;
  getRuntimeState(runtimeKey: MacRuntimeKey | string | null | undefined): TerminalRuntimeState;
  subscribeRuntime(runtimeKey: MacRuntimeKey | string | null | undefined, listener: () => void): () => void;
  getActiveRuntimeKey(): MacRuntimeKey | null;
  subscribeActiveRuntimeKey(listener: () => void): () => void;
  setActiveRuntimeKey(runtimeKey: MacRuntimeKey | string | null | undefined): void;
  reconnectRuntime(runtimeKey: MacRuntimeKey | string | null | undefined): boolean;
  recoverOnlineHosts(onlineDaemonIds: ReadonlySet<string>, nowMs?: number): number;
  disconnectRuntime(runtimeKey: MacRuntimeKey | string | null | undefined): boolean;
  sendInput(runtimeKey: MacRuntimeKey | string | null | undefined, data: string): boolean;
  updateViewport(runtimeKey: MacRuntimeKey | string | null | undefined, viewState: TerminalRuntimeViewState): boolean;
  resizeTerminal(runtimeKey: MacRuntimeKey | string | null | undefined, cols: number, rows: number): boolean;
  disposeRuntime(runtimeKey: MacRuntimeKey | string | null | undefined): void;
  releaseRuntime(runtimeKey: MacRuntimeKey | string | null | undefined): void;
  dispose(): void;
}

class MacRuntimeRegistryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MacRuntimeRegistryError';
  }
}

type RuntimeEntry = {
  runtime: TerminalRuntimeController;
  target: MacRuntimeEnsureTarget | null;
  targetSignature: string;
  connectedSignature: string;
  lastAutoRecoverAt?: number;
  unsubscribe: () => void;
};

const EMPTY_BUFFER_SNAPSHOT = createTerminalBufferStore().getState();

export const EMPTY_MAC_RUNTIME_STATE: TerminalRuntimeState = {
  connection: createIdleConnectionState(),
  buffer: EMPTY_BUFFER_SNAPSHOT,
  render: EMPTY_BUFFER_SNAPSHOT.renderBuffer,
  schedule: buildEmptyScheduleState(''),
  head: null,
};

function normalizeRuntimeKey(runtimeKey: MacRuntimeKey | string | null | undefined): MacRuntimeKey | null {
return (runtimeKey == null) ? (() => {
    return null;
  })() : (() => {
const normalized = String(runtimeKey).trim();
return (!normalized) ? (() => {
    return null;
  })() : (() => {
return normalized as MacRuntimeKey;
})();
})();
}

function requireRuntimeKey(runtimeKey: MacRuntimeKey | string | null | undefined): MacRuntimeKey {
const normalized = normalizeRuntimeKey(runtimeKey);
return (!normalized) ? (() => {
    throw new MacRuntimeRegistryError('Mac runtime key must be a non-empty string');
  })() : (() => {
return normalized;
})();
}

function buildRemoteTargetSignature(
  target: EditableHost | Host,
  connectionPlane: 'terminal' | 'control-only' = 'terminal',
) {
  const relayEndpoints = (target.relayEndpointCandidates ?? [])
    .map((ep) => `${ep.id ?? ''}:${ep.kind ?? ''}:${ep.host ?? ''}:${ep.port ?? ''}:${ep.authToken ?? ''}`)
    .join('|');
  return JSON.stringify({
    kind: 'remote',
    connectionPlane,
    name: target.name,
    bridgeHost: target.bridgeHost,
    bridgePort: target.bridgePort,
    sessionName: target.sessionName,
    authToken: target.authToken || '',
    daemonHostId: target.daemonHostId || '',
    relayHostId: target.relayHostId || '',
    tailscaleHost: target.tailscaleHost || '',
    relayEndpoints,
    authType: target.authType,
    password: target.password || '',
    privateKey: target.privateKey || '',
    autoCommand: target.autoCommand || '',
  });
}

function buildEnsureTargetSignature(target: MacRuntimeEnsureTarget) {
return (target.kind === 'local-tmux') ? (() => {
    return JSON.stringify({
      kind: 'local-tmux',
      sessionName: target.sessionName.trim(),
    });
  })() : (() => {
return buildRemoteTargetSignature(target.target, target.connectionPlane ?? 'terminal');
})();
}

function subscribeNoop() {
  return () => {};
}

function recordAlphaP0RuntimeRegistryEvent(
  eventName: 'runtimeConnectCalls' | 'runtimeDisconnectCalls' | 'runtimeViewportCalls',
  details: {
    runtimeKey: MacRuntimeKey;
    target?: MacRuntimeEnsureTarget | null;
    viewState?: TerminalRuntimeViewState;
  },
) {
const smoke = (globalThis as any).__ztermAlphaSmoke;
return (!smoke || typeof smoke !== 'object') ? (() => {
    return;
  })() : (() => {
const calls = Array.isArray(smoke[eventName]) ? smoke[eventName] : [];
const target = details.target;
const sessionName = target?.kind === 'local-tmux'
    ? target.sessionName
    : target?.kind === 'remote'
      ? target.target.sessionName
      : '';
calls.push({
    at: Date.now(),
    runtimeKey: details.runtimeKey,
    kind: target?.kind || 'unknown',
    sessionName,
    viewState: details.viewState,
  });
smoke[eventName] = calls;
})();
}

export function createMacRuntimeRegistry(factory: MacRuntimeFactory = createTerminalRuntime): MacRuntimeRegistry {
  const entries = new Map<MacRuntimeKey, RuntimeEntry>();
  const runtimeListeners = new Map<MacRuntimeKey, Set<() => void>>();
  const activeListeners = new Set<() => void>();
  let activeRuntimeKey: MacRuntimeKey | null = null;

  const emitRuntime = (runtimeKey: MacRuntimeKey) => {
    runtimeListeners.get(runtimeKey)?.forEach((listener) => listener());
  };

  const emitActive = () => {
    activeListeners.forEach((listener) => listener());
  };

  const getOrCreateEntry = (runtimeKey: MacRuntimeKey): RuntimeEntry => {
const existing = entries.get(runtimeKey);
return (existing) ? (() => {
      return existing;
    })() : (() => {
const runtime = factory();
const entry: RuntimeEntry = {
      runtime,
      target: null,
      targetSignature: '',
      connectedSignature: '',
      unsubscribe: runtime.subscribe(() => emitRuntime(runtimeKey)),
    };
entries.set(runtimeKey, entry);
runtime.setActivityMode(runtimeKey === activeRuntimeKey ? 'active' : 'idle');
emitRuntime(runtimeKey);
return entry;
})();
};

  const disposeRuntime = (runtimeKeyInput: MacRuntimeKey | string | null | undefined) => {
const runtimeKey = normalizeRuntimeKey(runtimeKeyInput);
return (!runtimeKey) ? (() => {
      return;
    })() : (() => {
const entry = entries.get(runtimeKey);
return (!entry) ? (() => {
      return;
    })() : (() => {
entry.unsubscribe();
entry.runtime.dispose();
entries.delete(runtimeKey);
((activeRuntimeKey === runtimeKey) ? (() => {
      activeRuntimeKey = null;
      emitActive();
    })() : undefined);
emitRuntime(runtimeKey);
})();
})();
};

  const connectEntry = (
    runtimeKey: MacRuntimeKey,
    entry: RuntimeEntry,
    target: MacRuntimeEnsureTarget,
    options?: { force?: boolean },
  ) => {
const nextSignature = buildEnsureTargetSignature(target);
return (!options?.force && entry.connectedSignature === nextSignature) ? (() => {
      return;
    })() : (() => {
((target.kind === 'local-tmux') ? (() => {
      const localTarget = {
        sessionName: target.sessionName.trim(),
        title: target.title,
      };
      ((options?.force) ? (() => {
        entry.runtime.connectLocalTmux(localTarget, { force: true });
      })() : (() => {
        entry.runtime.connectLocalTmux(localTarget);
      })());
    })() : (() => {
      entry.runtime.connectRemote(target.target, {
        mode: target.connectionPlane ?? 'terminal',
        ...(options?.force ? { force: true } : {}),
      });
    })());
recordAlphaP0RuntimeRegistryEvent('runtimeConnectCalls', { runtimeKey, target });
entry.connectedSignature = nextSignature;
})();
};

  return {
    ensureRuntime(target, options) {
const runtimeKey = requireRuntimeKey(target.runtimeKey);
const entry = getOrCreateEntry(runtimeKey);
const nextSignature = buildEnsureTargetSignature(target);
entry.target = target;
entry.targetSignature = nextSignature;
return (options?.connect === false) ? (() => {
        entry.runtime.setActivityMode(runtimeKey === activeRuntimeKey ? 'active' : 'idle');
        emitRuntime(runtimeKey);
        return entry.runtime;
      })() : (() => {
connectEntry(runtimeKey, entry, target);
entry.runtime.setActivityMode(runtimeKey === activeRuntimeKey ? 'active' : 'idle');
emitRuntime(runtimeKey);
return entry.runtime;
})();
},
    getRuntime(runtimeKeyInput) {
      const runtimeKey = normalizeRuntimeKey(runtimeKeyInput);
      return runtimeKey ? entries.get(runtimeKey)?.runtime ?? null : null;
    },
    getRuntimeState(runtimeKeyInput) {
const runtimeKey = normalizeRuntimeKey(runtimeKeyInput);
return (!runtimeKey) ? (() => {
        return EMPTY_MAC_RUNTIME_STATE;
      })() : (() => {
return entries.get(runtimeKey)?.runtime.getState() ?? EMPTY_MAC_RUNTIME_STATE;
})();
},
    subscribeRuntime(runtimeKeyInput, listener) {
const runtimeKey = normalizeRuntimeKey(runtimeKeyInput);
return (!runtimeKey) ? (() => {
        return subscribeNoop();
      })() : (() => {
let listeners = runtimeListeners.get(runtimeKey);
((!listeners) ? (() => {
        listeners = new Set();
        runtimeListeners.set(runtimeKey, listeners);
      })() : undefined);
listeners.add(listener);
return () => {
        listeners?.delete(listener);
        ((listeners?.size === 0) ? (() => {
          runtimeListeners.delete(runtimeKey);
        })() : undefined);
      };
})();
},
    getActiveRuntimeKey() {
      return activeRuntimeKey;
    },
    subscribeActiveRuntimeKey(listener) {
      activeListeners.add(listener);
      return () => activeListeners.delete(listener);
    },
    setActiveRuntimeKey(runtimeKeyInput) {
const nextRuntimeKey = normalizeRuntimeKey(runtimeKeyInput);
return (nextRuntimeKey === activeRuntimeKey) ? (() => {
        return;
      })() : (() => {
const previousRuntimeKey = activeRuntimeKey;
activeRuntimeKey = nextRuntimeKey;
((previousRuntimeKey && previousRuntimeKey !== nextRuntimeKey) ? (() => {
        entries.get(previousRuntimeKey)?.runtime.setActivityMode('idle');
        emitRuntime(previousRuntimeKey);
      })() : undefined);
((nextRuntimeKey) ? (() => {
        entries.get(nextRuntimeKey)?.runtime.setActivityMode('active');
        emitRuntime(nextRuntimeKey);
      })() : undefined);
emitActive();
})();
},
    reconnectRuntime(runtimeKeyInput) {
const runtimeKey = normalizeRuntimeKey(runtimeKeyInput);
return (!runtimeKey) ? (() => {
        return false;
      })() : (() => {
const entry = entries.get(runtimeKey);
return (!entry?.target) ? (() => {
        return false;
      })() : (() => {
entry.connectedSignature = '';
connectEntry(runtimeKey, entry, entry.target, { force: true });
entry.runtime.setActivityMode(runtimeKey === activeRuntimeKey ? 'active' : 'idle');
emitRuntime(runtimeKey);
return true;
})();
})();
},
    recoverOnlineHosts(onlineDaemonIds, nowMs = Date.now()) {
      const eligible = Array.from(entries.entries()).filter(([, entry]) => {
        const target = entry.target;
        const isErrored = entry.runtime.getState().connection.status === 'error';
        const matchIds = target?.kind === 'remote'
          ? [target.target.daemonHostId, target.target.relayHostId, target.target.relayDeviceId]
              .map((id) => (id ?? '').trim())
              .filter(Boolean)
          : [];
        const isOnlineMatch = matchIds.some((id) => onlineDaemonIds.has(id));
        const cooldownElapsed = entry.lastAutoRecoverAt === undefined || (nowMs - entry.lastAutoRecoverAt >= 12_000);
        return target?.kind === 'remote' && isErrored && isOnlineMatch && cooldownElapsed;
      });
      eligible.forEach(([runtimeKey, entry]) => {
        entry.lastAutoRecoverAt = nowMs;
        entry.connectedSignature = '';
        connectEntry(runtimeKey, entry, entry.target!, { force: true });
        entry.runtime.setActivityMode(runtimeKey === activeRuntimeKey ? 'active' : 'idle');
        emitRuntime(runtimeKey);
      });
      return eligible.length;
    },
    disconnectRuntime(runtimeKeyInput) {
const runtimeKey = normalizeRuntimeKey(runtimeKeyInput);
return (!runtimeKey) ? (() => {
        return false;
      })() : (() => {
const entry = entries.get(runtimeKey);
return (!entry) ? (() => {
        return false;
      })() : (() => {
entry.runtime.disconnect();
recordAlphaP0RuntimeRegistryEvent('runtimeDisconnectCalls', { runtimeKey, target: entry.target });
entry.connectedSignature = '';
emitRuntime(runtimeKey);
return true;
})();
})();
},
    sendInput(runtimeKeyInput, data) {
const runtime = this.getRuntime(runtimeKeyInput);
return (!runtime) ? (() => {
        return false;
      })() : (() => {
runtime.sendInput(data);
return true;
})();
},
    updateViewport(runtimeKeyInput, viewState) {
const runtimeKey = normalizeRuntimeKey(runtimeKeyInput);
const runtime = this.getRuntime(runtimeKeyInput);
return (!runtime) ? (() => {
        return false;
      })() : (() => {
recordAlphaP0RuntimeRegistryEvent('runtimeViewportCalls', {
        runtimeKey: runtimeKey!,
        target: entries.get(runtimeKey!)?.target,
        viewState,
      });
runtime.updateViewport(viewState);
return true;
})();
},
    resizeTerminal(runtimeKeyInput, cols, rows) {
const runtime = this.getRuntime(runtimeKeyInput);
return (!runtime) ? (() => {
        return false;
      })() : (() => {
runtime.resizeTerminal(cols, rows);
return true;
})();
},
    disposeRuntime,
    releaseRuntime: disposeRuntime,
    dispose() {
      const runtimeKeys = Array.from(entries.keys());
      runtimeKeys.forEach((runtimeKey) => disposeRuntime(runtimeKey));
      runtimeListeners.clear();
      activeListeners.clear();
      activeRuntimeKey = null;
    },
  };
}

export function useMacRuntimeState(
  registry: MacRuntimeRegistry,
  runtimeKey: MacRuntimeKey | string | null | undefined,
) {
  return useSyncExternalStore(
    runtimeKey ? (listener) => registry.subscribeRuntime(runtimeKey, listener) : subscribeNoop,
    () => registry.getRuntimeState(runtimeKey),
    () => EMPTY_MAC_RUNTIME_STATE,
  );
}
