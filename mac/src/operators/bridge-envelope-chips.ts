
import { evalNetworkWasm } from '@zterm/shared';

interface WasmMacChip<TTable, TInput, TOutput> {
  run(table: TTable, input: TInput): TOutput;
}
export interface MacBridgeEnvelopeInput {
  readonly type?: unknown;
  readonly payload?: unknown;
}

export interface AdmittedMacBridgeEnvelope {
  readonly type: string;
  readonly payload: Record<string, unknown>;
}

export interface MacBridgeEnvelopePolicy {
  readonly emptyTypeErrorCode: string;
  readonly allowEmptyObjectFallback: boolean;
}

export const MAC_BRIDGE_ENVELOPE_POLICY: MacBridgeEnvelopePolicy = Object.freeze({
  emptyTypeErrorCode: 'MAC_BRIDGE_EMPTY_FRAME_TYPE',
  allowEmptyObjectFallback: true,
});

export const MAC_BRIDGE_ENVELOPE_CHIP: WasmMacChip<
  MacBridgeEnvelopePolicy,
  MacBridgeEnvelopeInput,
  AdmittedMacBridgeEnvelope
> = {
    run(table, input) {
      return evalNetworkWasm<{ table: MacBridgeEnvelopePolicy; input: MacBridgeEnvelopeInput }, AdmittedMacBridgeEnvelope>('mac_mac_bridge_envelope_admit', { table, input });
    },
  };
