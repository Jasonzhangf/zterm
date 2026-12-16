import { bindTypedChips, chip, type CompositeChip } from '@zterm/runtime-contracts';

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

export const IOS_NATIVE_BRIDGE_ADMISSION_CHIP: CompositeChip<
  IosNativeBridgeAdmissionPolicy,
  AnyIosNativeBridgeDeps,
  AnyIosNativeBridgeDeps
> = bindTypedChips('ios.native_host.admit_bridges', 'raw_deps', 'verified_deps', [
  chip(
    'verify_core_transport_bridges',
    'raw_deps',
    'core_verified',
    'Pure',
    (policy: IosNativeBridgeAdmissionPolicy, deps: AnyIosNativeBridgeDeps) => {
      if (!deps.bridge || !deps.transport) {
        throw new TypeError(policy.coreErrorMessage);
      }
      return deps;
    },
  ),
  chip(
    'verify_device_capability_bridges',
    'core_verified',
    'verified_deps',
    'Pure',
    (policy: IosNativeBridgeAdmissionPolicy, deps: AnyIosNativeBridgeDeps) => {
      if (!deps.lifecycleBridge || !deps.permissionsBridge || !deps.imeBridge) {
        throw new TypeError(policy.capabilityErrorMessage);
      }
      return deps;
    },
  ),
]);
