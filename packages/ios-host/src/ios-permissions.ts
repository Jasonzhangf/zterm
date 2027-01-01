// @policy-table
/**
 * iOS permission state contracts.
 * Owns: typed permission state projection from Capacitor Permissions plugin.
 * Forbidden: raw native objects, UI truth, domain state, terminal data stream.
 */
import { evalV3ChipCold } from '@zterm/shared/chips/v3-chip-wasm';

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

function failPermission(message: string): never {
  throw new TypeError(message);
}

function validatePermissionField<T extends string>(
  op: 'validate-permission-kind' | 'validate-permission-state',
  fieldKey: 'kind' | 'state',
  value: unknown,
): T {
  const out = evalV3ChipCold<Record<string, unknown>, { valid: boolean }>(
    'ios_win_policy_eval',
    { op, [fieldKey]: (typeof value === 'string' && value) || '' },
  );
  const bad = !out.valid && failPermission('invalid permission ' + fieldKey + ': ' + String(value));
  void bad;
  return value as T;
}

export function validatePermissionKind(kind: unknown): IosPermissionKind {
  return validatePermissionField<IosPermissionKind>('validate-permission-kind', 'kind', kind);
}

export function validatePermissionState(state: unknown): IosPermissionState {
  return validatePermissionField<IosPermissionState>('validate-permission-state', 'state', state);
}

/** Projects a native permission state to a typed permission status. */
export function projectPermissionStatus(
  kind: unknown,
  state: unknown,
): IosPermissionStatus {
  const out = evalV3ChipCold<Record<string, unknown>, { verdict: string }>(
    'ios_win_policy_eval',
    {
      op: 'project-permission-status',
      kind: (typeof kind === 'string' && kind) || '',
      state: (typeof state === 'string' && state) || '',
    },
  );
  const badKind = out.verdict === 'invalid-kind' && failPermission('invalid permission kind: ' + String(kind));
  const badState = out.verdict === 'invalid-state' && failPermission('invalid permission state: ' + String(state));
  void badKind;
  void badState;
  return {
    kind: kind as IosPermissionKind,
    state: state as IosPermissionState,
  };
}

/**
 * Creates a typed permissions manager over a Capacitor bridge.
 * All native state is validated before projection.
 */
export function createIosPermissionsManager(bridge: IosPermissionsBridge) {
  async function check(kind: IosPermissionKind): Promise<IosPermissionStatus> {
    const state = await bridge.check(kind);
    return projectPermissionStatus(kind, state);
  }
  async function request(kind: IosPermissionKind): Promise<IosPermissionStatus> {
    const state = await bridge.request(kind);
    return projectPermissionStatus(kind, state);
  }
  async function checkAll(): Promise<readonly IosPermissionStatus[]> {
    const kinds: IosPermissionKind[] = ['camera', 'microphone', 'location', 'notification'];
    return Promise.all(Array.from(kinds, check));
  }
  return { check, request, checkAll };
}
