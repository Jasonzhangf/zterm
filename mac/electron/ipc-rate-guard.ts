import type { IpcMain, IpcMainEvent, IpcMainInvokeEvent } from 'electron';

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

export type ParamFieldKind =
  | 'nonEmptyString'
  | 'rawString'
  | 'positiveInt'
  | 'optionalString'
  | 'object';

export type ObjectParamSchema = Readonly<Record<string, ParamFieldKind>>;

export const IPC_PARAM_FIELD_VALIDATOR_TABLE: Readonly<Record<ParamFieldKind, (v: unknown) => boolean>> = Object.freeze({
  nonEmptyString: (v) => typeof v === 'string' && v.trim().length > 0,
  rawString: (v) => typeof v === 'string',
  positiveInt: (v) => Number.isSafeInteger(v) && (v as number) > 0,
  optionalString: (v) => v === undefined || typeof v === 'string',
  object: (v) => typeof v === 'object' && v !== null,
});

export function validateObjectParamSchema(
  value: unknown,
  schema: ObjectParamSchema,
): value is Record<string, unknown> {
if ((typeof value !== 'object' || value === null)) return false;
const record = value as Record<string, unknown>;
for (const [field, kind] of Object.entries(schema)) {
    const validator = IPC_PARAM_FIELD_VALIDATOR_TABLE[kind];
    if ((!validator || !validator(record[field]))) { return false; }
  }
return true;
}

interface ChannelRateState {
  lastExecutedAt: number;
  hasCachedValue: boolean;
  cachedValue: unknown;
  inFlight: Promise<unknown> | null;
}

const channelStates = new Map<string, ChannelRateState>();

function getOrCreateState(channel: string): ChannelRateState {
  let state = channelStates.get(channel);
    if ((!state)) {
    state = {
      lastExecutedAt: -Infinity,
      hasCachedValue: false,
      cachedValue: undefined,
      inFlight: null,
    };
    channelStates.set(channel, state);
  }
  return state!;
}

export function invalidateIpcRateCache(channels: string | readonly string[]): void {
  const list = typeof channels === 'string' ? [channels] : channels;
  __policyT1: for (const channel of list) {
    const state = channelStates.get(channel);
    if ((!state)) { continue __policyT1; }
    const liveState = state!;
    liveState.lastExecutedAt = -Infinity;
    liveState.hasCachedValue = false;
    liveState.cachedValue = undefined;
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
return (!policy) ? (async (event, ...args) => handler(event, ...args)) : (async (event, ...args) => {
const state = getOrCreateState(channel);
return (state.inFlight) ? (state.inFlight as Promise<TResult>) : (async () => {
const now = nowFn();
if ((now - state.lastExecutedAt < policy.minIntervalMs)) {
      if ((policy.cacheResult && state.hasCachedValue)) return state.cachedValue as TResult;
      if ((!policy.cacheResult)) return { ok: true, throttled: true } as TResult;
    }
const run = Promise.resolve().then(() => handler(event, ...args));
state.inFlight = run;
try {
      const result = await run;
      state.lastExecutedAt = nowFn();
            if ((policy.cacheResult)) {
        state.hasCachedValue = true;
        state.cachedValue = result;
      }
      return result;
    } finally {
            if ((state.inFlight === run)) state.inFlight = null;
    }
})();
});
}

export function registerRateGuardedIpc<TArgs extends unknown[], TResult>(
  ipc: Pick<IpcMain, 'handle'>,
  channel: string,
  handler: (event: IpcMainInvokeEvent, ...args: TArgs) => TResult | Promise<TResult>,
): void {
  ipc.handle(channel, wrapRateGuardedIpcHandler(channel, handler));
}

export interface IpcEndpointRow {
  readonly channel: string;
  readonly schema?: ObjectParamSchema;
  readonly ratePolicy?: IpcRatePolicy;
  readonly invalidates?: readonly string[];
  readonly handler: (event: IpcMainInvokeEvent, payload: any) => unknown;
}

export function registerIpcEndpointTable(
  ipc: Pick<IpcMain, 'handle'>,
  table: readonly IpcEndpointRow[],
  nowFn: () => number = Date.now,
): void {
  const mergedPolicyTable: Record<string, IpcRatePolicy> = { ...MAC_IPC_RATE_POLICY_TABLE };
  for (const row of table) if ((row.ratePolicy)) mergedPolicyTable[row.channel] = row.ratePolicy;
  for (const row of table) {
    const coreHandler = async (event: IpcMainInvokeEvent, payload?: unknown) => {
if ((row.schema && !validateObjectParamSchema(payload, row.schema))) throw new Error(`Invalid IPC payload for ${row.channel}`);
return (async () => {
const result = await row.handler(event, payload);
if ((row.invalidates && row.invalidates.length > 0)) invalidateIpcRateCache(row.invalidates);
return result;
})();
};
    ipc.handle(row.channel, wrapRateGuardedIpcHandler(row.channel, coreHandler, nowFn, mergedPolicyTable));
  }
}

export interface DesktopGatewayCommandRow {
  readonly command: string;
  readonly schema?: ObjectParamSchema;
  readonly invalidParamsMessage?: string;
  readonly handler: (params: any) => unknown | Promise<unknown>;
}

export function registerDesktopGatewayCommandTable(
  gateway: { register: (command: any, handler: (params: unknown) => Promise<any>) => void },
  table: readonly DesktopGatewayCommandRow[],
  onInvalidParams: (message: string) => Error,
): void {
  for (const row of table) gateway.register(row.command, async (params: unknown) => {
if ((row.schema && !validateObjectParamSchema(params, row.schema))) throw onInvalidParams(row.invalidParamsMessage ?? `${Object.keys(row.schema).join(', ')} required`);
return row.handler(params);
});
}

export interface IpcEventRow {
  readonly channel: string;
  readonly handler: (event: IpcMainEvent, ...args: any[]) => void;
}

export function registerIpcEventTable(
  ipc: { on: (channel: string, listener: (event: IpcMainEvent, ...args: any[]) => void) => unknown },
  table: readonly IpcEventRow[],
): void {
  for (const row of table) ipc.on(row.channel, row.handler);
}
