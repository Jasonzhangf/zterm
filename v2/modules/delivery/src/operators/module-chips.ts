import { bindTypedChips, chip } from '@zterm/shared/fsm/chips';

export const V2_DELIVERY_ATTEMPT_CHIP = bindTypedChips<null, Record<string, unknown>, Record<string, unknown>>(
  'v2.delivery.message_attempt',
  'delivery_input',
  'admitted_attempt',
  [
    chip('verify_envelope_target', 'delivery_input', 'validated', 'Read', (_ctx, payload: Record<string, unknown>) => {
      if (!payload || typeof payload !== 'object') {
        throw new TypeError('v2.delivery.message_attempt: object payload required');
      }
      return payload;
    }),
    chip('enforce_attempt_window', 'validated', 'admitted_attempt', 'Pure', (_ctx, payload: Record<string, unknown>) => ({
      ...payload,
    })),
  ],
);
