// @policy-table
import { evalV3ChipCold } from '@zterm/shared/chips/v3-chip-wasm';

export interface IosNativeBridgeDeps<B, T, L, P, I> {
  readonly bridge: B;
  readonly transport: T;
  readonly lifecycleBridge: L;
  readonly permissionsBridge: P;
  readonly imeBridge: I;
}

export interface IosNativeBridgeAdmissionPolicy {
  readonly coreErrorMessage: string;
  readonly capabilityErrorMessage: string;
}

export const IOS_NATIVE_BRIDGE_ADMISSION_POLICY: IosNativeBridgeAdmissionPolicy = Object.freeze({
  coreErrorMessage: 'iOS WebView bridge and host transport are required',
  capabilityErrorMessage: 'iOS lifecycle, permissions, and IME bridges are required',
});

type AnyIosNativeBridgeDeps = IosNativeBridgeDeps<unknown, unknown, unknown, unknown, unknown>;

function throwBridgeError(message: string): never {
  throw new Error(message);
}

export const IOS_NATIVE_BRIDGE_ADMISSION_CHIP: WasmHostChip<
  IosNativeBridgeAdmissionPolicy,
  AnyIosNativeBridgeDeps,
  AnyIosNativeBridgeDeps
> = {
  run(table, input) {
    const out = evalV3ChipCold<Record<string, unknown>, { verdict: string }>(
      'ios_win_policy_eval',
      {
        op: 'admit-native-bridges',
        hasBridge: Boolean(input.bridge),
        hasTransport: Boolean(input.transport),
        hasLifecycle: Boolean(input.lifecycleBridge),
        hasPermissions: Boolean(input.permissionsBridge),
        hasIme: Boolean(input.imeBridge),
      },
    );
    const failCore = out.verdict === 'missing-core' && throwBridgeError(table.coreErrorMessage);
    const failCap = out.verdict === 'missing-capabilities' && throwBridgeError(table.capabilityErrorMessage);
    void failCore;
    void failCap;
    return input;
  },
};

interface WasmHostChip<TTable, THotInput, TOutput> {
  run(table: TTable, input: THotInput): TOutput;
}
