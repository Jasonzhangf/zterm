// @policy-table
/**
 * iOS device lifecycle signal contracts.
 * Owns: typed device lifecycle signal projection from Capacitor AppState events.
 * Forbidden: raw native objects, UI truth, domain state, terminal data stream.
 */
import type { Disposable } from '@zterm/runtime-contracts';
import { evalV3ChipCold } from '@zterm/shared/chips/v3-chip-wasm';

export const IOS_LIFECYCLE_CHANNEL = 'zterm:ios:lifecycle' as const;

export type IosDeviceLifecycleSignal =
  | 'foreground-resume'
  | 'background-entered'
  | 'memory-warning'
  | 'low-battery'
  | 'network-status-change';

export function isIosDeviceLifecycleSignal(value: unknown): value is IosDeviceLifecycleSignal {
  const out = evalV3ChipCold<Record<string, unknown>, { isSignal: boolean }>(
    'ios_win_policy_eval',
    {
      op: 'is-device-lifecycle-signal',
      value: (typeof value === 'string' && value) || '',
    },
  );
  return out.isSignal;
}

function failLifecycle(message: string): never {
  throw new TypeError(message);
}

/** Projects a Capacitor AppState change into a typed iOS device lifecycle signal. */
export function projectAppStateChange(appState: {
  isActive: boolean;
  isMultiTasking: boolean;
  batteryLevel?: number;
}): IosDeviceLifecycleSignal {
  const hasState = typeof appState === 'object' && appState !== null;
  const req: Record<string, unknown> = {
    op: 'project-app-state-change',
    hasState,
    isActive: Boolean(hasState && appState.isActive === true),
  };
  const setBattery = hasState && typeof appState.batteryLevel === 'number' && Object.assign(req, { batteryLevel: appState.batteryLevel });
  void setBattery;
  const out = evalV3ChipCold<Record<string, unknown>, { signal: string }>('ios_win_policy_eval', req);
  const invalid = out.signal === 'invalid' && failLifecycle('appState is required');
  void invalid;
  return out.signal as IosDeviceLifecycleSignal;
}

interface IosAppStateListener {
  (state: { isActive: boolean; isMultiTasking: boolean }): void;
}

interface IosDeviceLifecycleListener {
  (signal: IosDeviceLifecycleSignal): void;
}

export interface IosDeviceLifecycleBridge {
  getAppState(): { isActive: boolean; isMultiTasking: boolean; batteryLevel?: number };
  addAppStateListener(listener: IosAppStateListener): Disposable;
}

/**
 * Creates a typed device lifecycle manager over a Capacitor bridge.
 * No raw native objects escape this boundary.
 */
export function createIosDeviceLifecycleManager(bridge: IosDeviceLifecycleBridge) {
  function getCurrentSignal(): IosDeviceLifecycleSignal {
    return projectAppStateChange(bridge.getAppState());
  }
  function subscribe(listener: IosDeviceLifecycleListener): Disposable {
    function handleState(state: { isActive: boolean; isMultiTasking: boolean }) {
      listener(projectAppStateChange(state));
    }
    return bridge.addAppStateListener(handleState);
  }
  return { getCurrentSignal, subscribe };
}
