import { bindTypedChips, chip } from '@zterm/shared/fsm/chips';

export const V2_BOARD_PROJECTION_CHIP = bindTypedChips<null, Record<string, unknown>, Record<string, unknown>>(
  'v2.board.project_top_five',
  'raw_tickets',
  'top_five_slice',
  [
    chip('verify_ticket_list', 'raw_tickets', 'validated', 'Read', (_ctx, payload: Record<string, unknown>) => {
      if (!payload || typeof payload !== 'object') {
        throw new TypeError('v2.board.project_top_five: object payload required');
      }
      return payload;
    }),
    chip('bound_top_five', 'validated', 'top_five_slice', 'Pure', (_ctx, payload: Record<string, unknown>) => ({
      ...payload,
    })),
  ],
);
