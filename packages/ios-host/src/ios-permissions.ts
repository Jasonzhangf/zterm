// @policy-table
/**
 * iOS permission state contracts.
 * Owns: typed permission state projection from Capacitor Permissions plugin.
 * Forbidden: raw native objects, UI truth, domain state, terminal data stream.
 */
import { IOS_PERMISSION_VALIDATION_CHIP } from './operators/host-validation-chips.ts';

export type IosPermissionKind = 'camera' | 'microphone' | 'location' | 'notification';

export type IosPermissionState = 'granted' | 'denied' | 'prompt' | 'restricted';

export interface IosPermissionStatus {
  readonly kind: IosPermissionKind;
  readonly state: IosPermissionState;
}

export interface IosPermissionsBridge {
  check(permission: IosPermissionKind): Promise<IosPermissionState>;
  request(permission: IosPermissionKind): Promise<IosPermissionState>;
}

function isPermissionKind(value: unknown): value is IosPermissionKind {
  return IOS_PERMISSION_VALIDATION_CHIP.run({ field: 'kind', value }).valid;
}

function isPermissionState(value: unknown): value is IosPermissionState {
  return IOS_PERMISSION_VALIDATION_CHIP.run({ field: 'state', value }).valid;
}

export function validatePermissionKind(kind: unknown): IosPermissionKind {
return (!isPermissionKind(kind)) ? (() => { throw new TypeError(`invalid permission kind: ${String(kind)}`); })() : (() => {
return kind;
})();
}

export function validatePermissionState(state: unknown): IosPermissionState {
return (!isPermissionState(state)) ? (() => { throw new TypeError(`invalid permission state: ${String(state)}`); })() : (() => {
return state;
})();
}

/** Projects a native permission state to a typed permission status. */
export function projectPermissionStatus(
  kind: unknown,
  state: unknown,
): IosPermissionStatus {
  return {
    kind: validatePermissionKind(kind),
    state: validatePermissionState(state),
  };
}

/**
 * Creates a typed permissions manager over a Capacitor bridge.
 * All native state is validated before projection.
 */
export function createIosPermissionsManager(bridge: IosPermissionsBridge) {
  return {
    async check(kind: IosPermissionKind): Promise<IosPermissionStatus> {
      const state = await bridge.check(kind);
      return projectPermissionStatus(kind, state);
    },
    async request(kind: IosPermissionKind): Promise<IosPermissionStatus> {
      const state = await bridge.request(kind);
      return projectPermissionStatus(kind, state);
    },
    async checkAll(): Promise<readonly IosPermissionStatus[]> {
      const kinds: IosPermissionKind[] = ['camera', 'microphone', 'location', 'notification'];
      return Promise.all(kinds.map(async (kind) => this.check(kind)));
    },
  };
}
