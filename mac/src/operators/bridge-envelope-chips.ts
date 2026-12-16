import { bindTypedChips, chip, type CompositeChip } from '@zterm/runtime-contracts';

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

export const MAC_BRIDGE_ENVELOPE_CHIP: CompositeChip<
  MacBridgeEnvelopePolicy,
  MacBridgeEnvelopeInput,
  AdmittedMacBridgeEnvelope
> = bindTypedChips('mac.bridge_envelope.admit', 'raw_frame', 'admitted_frame', [
  chip(
    'validate_frame_type',
    'raw_frame',
    'typed_frame',
    'Pure',
    (policy: MacBridgeEnvelopePolicy, frame: MacBridgeEnvelopeInput) => {
      const type = typeof frame?.type === 'string' ? frame.type.trim() : '';
      if (!type) {
        throw new Error(policy.emptyTypeErrorCode);
      }
      return { type, rawPayload: frame?.payload };
    },
  ),
  chip(
    'normalize_frame_payload',
    'typed_frame',
    'admitted_frame',
    'Pure',
    (policy: MacBridgeEnvelopePolicy, stage: { type: string; rawPayload: unknown }): AdmittedMacBridgeEnvelope => {
      const isPlainObj =
        stage.rawPayload && typeof stage.rawPayload === 'object' && !Array.isArray(stage.rawPayload);
      if (!isPlainObj && !policy.allowEmptyObjectFallback) {
        throw new Error('MAC_BRIDGE_PAYLOAD_OBJECT_REQUIRED');
      }
      const payload = isPlainObj ? (stage.rawPayload as Record<string, unknown>) : {};
      return Object.freeze({ type: stage.type, payload });
    },
  ),
]);
