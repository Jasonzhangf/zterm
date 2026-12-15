import { bindTypedChips, chip } from '@zterm/shared/fsm/chips';

export const V2_ACCOUNTS_SESSION_CHIP = bindTypedChips<null, Record<string, unknown>, Record<string, unknown>>(
  'v2.accounts.session_verify',
  'token_input',
  'verified_token',
  [
    chip('verify_token_present', 'token_input', 'validated', 'Read', (_ctx, payload: Record<string, unknown>) => {
      if (!payload || typeof payload !== 'object') {
        throw new TypeError('v2.accounts.session_verify: object payload required');
      }
      return payload;
    }),
    chip('normalize_session_scope', 'validated', 'verified_token', 'Pure', (_ctx, payload: Record<string, unknown>) => ({
      ...payload,
    })),
  ],
);
