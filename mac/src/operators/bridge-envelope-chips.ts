import { bindTypedChips, chip } from '@zterm/runtime-contracts';

export interface MacBridgeEnvelopeInput {
  readonly type?: unknown;
  readonly payload?: unknown;
}

export interface AdmittedMacBridgeEnvelope {
  readonly type: string;
  readonly payload: Record<string, unknown>;
}

export const MAC_BRIDGE_ENVELOPE_CHIP = bindTypedChips<
  null,
  MacBridgeEnvelopeInput,
  AdmittedMacBridgeEnvelope
>('mac.bridge_envelope.admit', 'raw_frame', 'admitted_frame', [
  chip('validate_frame_type', 'raw_frame', 'typed_frame', 'Pure', (_ctx, frame: MacBridgeEnvelopeInput) => {
    const type = typeof frame?.type === 'string' ? frame.type.trim() : '';
    if (!type) {
      throw new Error('MAC_BRIDGE_EMPTY_FRAME_TYPE');
    }
    return { type, rawPayload: frame?.payload };
  }),
  chip('normalize_frame_payload', 'typed_frame', 'admitted_frame', 'Pure', (_ctx, stage: { type: string; rawPayload: unknown }): AdmittedMacBridgeEnvelope => {
    const payload =
      stage.rawPayload && typeof stage.rawPayload === 'object' && !Array.isArray(stage.rawPayload)
        ? (stage.rawPayload as Record<string, unknown>)
        : {};
    return Object.freeze({ type: stage.type, payload });
  }),
]);
