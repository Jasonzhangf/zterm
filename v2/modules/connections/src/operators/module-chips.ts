import { bindTypedChips, chip } from '@zterm/shared/fsm/chips';

export const V2_CONNECTIONS_LINK_CHIP = bindTypedChips<null, Record<string, unknown>, Record<string, unknown>>(
  'v2.connections.machine_link_admit',
  'link_request',
  'admitted_link',
  [
    chip('verify_machine_id', 'link_request', 'validated', 'Read', (_ctx, payload: Record<string, unknown>) => {
      if (!payload || typeof payload !== 'object') {
        throw new TypeError('v2.connections.machine_link_admit: object payload required');
      }
      return payload;
    }),
    chip('enforce_link_bounds', 'validated', 'admitted_link', 'Pure', (_ctx, payload: Record<string, unknown>) => ({
      ...payload,
    })),
  ],
);
