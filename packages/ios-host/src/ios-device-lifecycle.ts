// @policy-table
/**
 * iOS device lifecycle signal contracts.
 * Owns: typed device lifecycle signal projection from Capacitor AppState events.
 * Forbidden: raw native objects, UI truth, domain state, terminal data stream.
 */
import type { Disposable } from '@zterm/runtime-contracts';
import {
  IOS_APP_STATE_PROJECTION_CHIP,
  IOS_DEVICE_LIFECYCLE_SIGNAL_CHIP,
} from './operators/host-validation-chips.ts';

export const IOS_LIFECYCLE_CHANNEL = 'zterm:ios:lifecycle' as const;

export type IosDeviceLifecycleSignal =
  | 'foreground-resume'
  | 'background-entered'
  | 'memory-warning'
  | 'low-battery'
  | 'network-status-change';

export function isIosDeviceLifecycleSignal(value: unknown): value is IosDeviceLifecycleSignal {
  return IOS_DEVICE_LIFECYCLE_SIGNAL_CHIP.run({ value }).valid;
}

/** Projects a Capacitor AppState change into a typed iOS device lifecycle signal. */
export function projectAppStateChange(appState: {
  isActive: boolean;
  isMultiTasking: boolean;
  batteryLevel?: number;
}): IosDeviceLifecycleSignal {
const hasState = typeof appState === 'object' && appState !== null;
return (!hasState) ? (() => { throw new TypeError('appState is required'); })() : (() => {
const projection = IOS_APP_STATE_PROJECTION_CHIP.run({
    hasState,
    isActive: appState.isActive === true,
    batteryLevelPresent: appState.batteryLevel !== undefined,
    batteryLevel: appState.batteryLevel ?? 0,
  });
return (projection.invalid) ? (() => { throw new TypeError('appState is required'); })() : (() => {
return projection.signal;
})();
})();
}

export interface IosDeviceLifecycleBridge {
  getAppState(): { isActive: boolean; isMultiTasking: boolean; batteryLevel?: number };
  addAppStateListener(listener: (state: { isActive: boolean; isMultiTasking: boolean }) => void): Disposable;
}

/**
 * Creates a typed device lifecycle manager over a Capacitor bridge.
 * No raw native objects escape this boundary.
 */
export function createIosDeviceLifecycleManager(bridge: IosDeviceLifecycleBridge) {
  return {
    getCurrentSignal(): IosDeviceLifecycleSignal {
      return projectAppStateChange(bridge.getAppState());
    },
    subscribe(listener: (signal: IosDeviceLifecycleSignal) => void): Disposable {
      return bridge.addAppStateListener((state) => {
        listener(projectAppStateChange(state));
      });
    },
  };
}
