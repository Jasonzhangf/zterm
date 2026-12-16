import { bindTypedChips, chip, type CompositeChip } from '@zterm/runtime-contracts';

export interface IosBridgeEndpointPair<B, T> {
  readonly bridge: B;
  readonly transport: T;
}

export interface IosBridgeBindingPolicy {
  readonly missingBridgeMessage: string;
  readonly missingTransportMessage: string;
}

export const IOS_BRIDGE_BINDING_POLICY: IosBridgeBindingPolicy = Object.freeze({
  missingBridgeMessage: 'IosWebViewBridge object is required',
  missingTransportMessage: 'IosHostTransport object is required',
});

type AnyPair = IosBridgeEndpointPair<unknown, unknown>;

export const IOS_BRIDGE_BINDING_CHIP: CompositeChip<
  IosBridgeBindingPolicy,
  AnyPair,
  AnyPair
> = bindTypedChips('ios_host.bind_adapter', 'raw_pair', 'verified_pair', [
  chip(
    'verify_webview_bridge',
    'raw_pair',
    'bridge_checked',
    'Pure',
    (policy: IosBridgeBindingPolicy, pair: AnyPair) => {
      if (!pair || typeof pair.bridge !== 'object' || pair.bridge === null) {
        throw new TypeError(policy.missingBridgeMessage);
      }
      return pair;
    },
  ),
  chip(
    'verify_host_transport',
    'bridge_checked',
    'verified_pair',
    'Pure',
    (policy: IosBridgeBindingPolicy, pair: AnyPair) => {
      if (typeof pair.transport !== 'object' || pair.transport === null) {
        throw new TypeError(policy.missingTransportMessage);
      }
      return pair;
    },
  ),
]);
