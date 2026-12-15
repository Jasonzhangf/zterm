import { bindTypedChips, chip } from '@zterm/shared/fsm/chips';

export const V2_TICKETS_WRITE_CHIP = bindTypedChips<null, Record<string, unknown>, Record<string, unknown>>(
  'v2.tickets.admit_operation',
  'ticket_op_input',
  'admitted_ticket_op',
  [
    chip('verify_goal_parent', 'ticket_op_input', 'validated', 'Read', (_ctx, payload: Record<string, unknown>) => {
      if (!payload || typeof payload !== 'object') {
        throw new TypeError('v2.tickets.admit_operation: object payload required');
      }
      return payload;
    }),
    chip('verify_attribution_guard', 'validated', 'admitted_ticket_op', 'Pure', (_ctx, payload: Record<string, unknown>) => ({
      ...payload,
    })),
  ],
);
