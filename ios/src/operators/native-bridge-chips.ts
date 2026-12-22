// @policy-table
import { evalNetworkWasm } from '@zterm/shared/remote-window/zterm-network-wasm';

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

export const IOS_NATIVE_BRIDGE_ADMISSION_CHIP: WasmHostChip<
  IosNativeBridgeAdmissionPolicy,
  AnyIosNativeBridgeDeps,
  AnyIosNativeBridgeDeps
> = {
  run(table, input) {
    const payload = Object.fromEntries(
      Object.entries(input).map(([key, value]) => [key, value ? {} : null]),
    );
    evalNetworkWasm<unknown, unknown>('ios.native_host.admit_bridges', { table, input: payload });
    return input;
  },
};
interface WasmHostChip<TTable, THotInput, TOutput> {
  run(table: TTable, input: THotInput): TOutput;
}
