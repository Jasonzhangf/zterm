import type { IpcMain, IpcMainInvokeEvent } from 'electron';

export interface IpcRatePolicy {
  readonly minIntervalMs: number;
  readonly cacheResult: boolean;
}

/**
 * Declarative frequency protection table for Mac Electron main-process IPC channels.
 * Prevents renderer re-render/effect storms from flooding macOS system daemons (e.g. pboard)
 * or repeating expensive OS/FS queries faster than the allowed cadence.
 */
export const MAC_IPC_RATE_POLICY_TABLE: Record<string, IpcRatePolicy> = {
  'zterm:clipboard:read-text': { minIntervalMs: 800, cacheResult: true },
  'zterm:clipboard:read-image-png': { minIntervalMs: 800, cacheResult: true },
  'zterm:network:list-interfaces': { minIntervalMs: 2000, cacheResult: true },
  'zterm:permissions:check-all': { minIntervalMs: 2000, cacheResult: true },
  'zterm:app-update:check': { minIntervalMs: 10000, cacheResult: true },
  'zterm:diagnostics:write-report': { minIntervalMs: 2000, cacheResult: false },
};

interface ChannelRateState {
  lastExecutedAt: number;
  hasCachedValue: boolean;
  cachedValue: unknown;
  inFlight: Promise<unknown> | null;
}

const channelStates = new Map<string, ChannelRateState>();

function getOrCreateState(channel: string): ChannelRateState {
  let state = channelStates.get(channel);
  if (!state) {
    state = {
      lastExecutedAt: -Infinity,
      hasCachedValue: false,
      cachedValue: undefined,
      inFlight: null,
    };
    channelStates.set(channel, state);
  }
  return state;
}

export function invalidateIpcRateCache(channels: string | readonly string[]): void {
  const list = typeof channels === 'string' ? [channels] : channels;
  for (const channel of list) {
    const state = channelStates.get(channel);
    if (!state) continue;
    state.lastExecutedAt = -Infinity;
    state.hasCachedValue = false;
    state.cachedValue = undefined;
  }
}

export function resetAllIpcRateStatesForTest(): void {
  channelStates.clear();
}

export function wrapRateGuardedIpcHandler<TArgs extends unknown[], TResult>(
  channel: string,
  handler: (event: IpcMainInvokeEvent, ...args: TArgs) => TResult | Promise<TResult>,
  nowFn: () => number = Date.now,
  policyTable: Record<string, IpcRatePolicy> = MAC_IPC_RATE_POLICY_TABLE,
): (event: IpcMainInvokeEvent, ...args: TArgs) => Promise<TResult> {
  const policy = policyTable[channel];
  if (!policy) {
    return async (event, ...args) => handler(event, ...args);
  }
  return async (event, ...args) => {
    const state = getOrCreateState(channel);
    if (state.inFlight) {
      return state.inFlight as Promise<TResult>;
    }
    const now = nowFn();
    if (now - state.lastExecutedAt < policy.minIntervalMs) {
      if (policy.cacheResult && state.hasCachedValue) {
        return state.cachedValue as TResult;
      }
      if (!policy.cacheResult) {
        return { ok: true, throttled: true } as TResult;
      }
    }
    const run = Promise.resolve().then(() => handler(event, ...args));
    state.inFlight = run;
    try {
      const result = await run;
      state.lastExecutedAt = nowFn();
      if (policy.cacheResult) {
        state.hasCachedValue = true;
        state.cachedValue = result;
      }
      return result;
    } finally {
      if (state.inFlight === run) {
        state.inFlight = null;
      }
    }
  };
}

export function registerRateGuardedIpc<TArgs extends unknown[], TResult>(
  ipc: Pick<IpcMain, 'handle'>,
  channel: string,
  handler: (event: IpcMainInvokeEvent, ...args: TArgs) => TResult | Promise<TResult>,
): void {
  ipc.handle(channel, wrapRateGuardedIpcHandler(channel, handler));
}
