import { evalNetworkWasm } from '@zterm/shared/remote-window/zterm-network-wasm';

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

interface WasmIosHostChip<TTable, THotInput, TOutput> {
  run(table: TTable, input: THotInput): TOutput;
}

export const IOS_BRIDGE_BINDING_CHIP: WasmIosHostChip<
  IosBridgeBindingPolicy,
  AnyPair,
  AnyPair
> = {
  run(table, input) {
    evalNetworkWasm<{ table: IosBridgeBindingPolicy; input: AnyPair }, unknown>(
      'ios_host_bind_adapter',
      { table, input },
    );
    return input;
  },
};
