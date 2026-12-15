import { bindTypedChips, chip } from '@zterm/runtime-contracts';

export interface IosNativeBridgeDeps<B, T, L, P, I> {
  readonly bridge: B;
  readonly transport: T;
  readonly lifecycleBridge: L;
  readonly permissionsBridge: P;
  readonly imeBridge: I;
}

export const IOS_NATIVE_BRIDGE_ADMISSION_CHIP = bindTypedChips<
  null,
  IosNativeBridgeDeps<unknown, unknown, unknown, unknown, unknown>,
  IosNativeBridgeDeps<unknown, unknown, unknown, unknown, unknown>
>('ios.native_host.admit_bridges', 'raw_deps', 'verified_deps', [
  chip('verify_core_transport_bridges', 'raw_deps', 'core_verified', 'Pure', (_ctx, deps) => {
    if (!deps.bridge || !deps.transport) {
      throw new TypeError('iOS WebView bridge and host transport are required');
    }
    return deps;
  }),
  chip('verify_device_capability_bridges', 'core_verified', 'verified_deps', 'Pure', (_ctx, deps) => {
    if (!deps.lifecycleBridge || !deps.permissionsBridge || !deps.imeBridge) {
      throw new TypeError('iOS lifecycle, permissions, and IME bridges are required');
    }
    return deps;
  }),
]);
