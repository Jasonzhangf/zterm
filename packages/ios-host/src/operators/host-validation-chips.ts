import { bindTypedChips, chip } from '@zterm/runtime-contracts';

export interface IosBridgeEndpointPair<B, T> {
  readonly bridge: B;
  readonly transport: T;
}

export const IOS_BRIDGE_BINDING_CHIP = bindTypedChips<
  null,
  IosBridgeEndpointPair<unknown, unknown>,
  IosBridgeEndpointPair<unknown, unknown>
>('ios_host.bind_adapter', 'raw_pair', 'verified_pair', [
  chip('verify_webview_bridge', 'raw_pair', 'bridge_checked', 'Pure', (_ctx, pair) => {
    if (!pair || typeof pair.bridge !== 'object' || pair.bridge === null) {
      throw new TypeError('IosWebViewBridge object is required');
    }
    return pair;
  }),
  chip('verify_host_transport', 'bridge_checked', 'verified_pair', 'Pure', (_ctx, pair) => {
    if (typeof pair.transport !== 'object' || pair.transport === null) {
      throw new TypeError('IosHostTransport object is required');
    }
    return pair;
  }),
]);
