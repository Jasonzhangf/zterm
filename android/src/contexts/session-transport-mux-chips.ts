import { MUX_CHANNEL_OPEN_INTENT_ADMISSION_TABLE, MUX_CHANNEL_OPENED_ADMISSION_TABLE, MUX_READY_CHANNEL_DISPATCH_GATE_TABLE } from './session-transport-mux-chips.tables.generated';
// @policy-table
import { networkWasmChip } from '@zterm/shared';

import type { TerminalBackendKind } from '@zterm/shared/protocol';

export const SESSION_MUX_OPEN_INTENT_ERROR_MESSAGE_TABLE: Record<
  'blank-identity' | 'missing-backend' | 'missing-identity',
  string
> = {
  'blank-identity': 'terminal mux exact session identity is required',
  'missing-identity': 'terminal mux Rex exact session identity is required',
  'missing-backend': 'terminal mux exact session backend is required',
};

export type SessionMuxOpenIntentFailureReason =
  | 'blank-identity'
  | 'missing-backend'
  | 'missing-identity';

// ---------------------------------------------------------------------------
// 1. Mux Channel Open Intent Admission (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type MuxChannelOpenIntentOutcome =
  | 'reject-rex-missing-identity'
  | 'reject-blank-identity'
  | 'reject-missing-backend'
  | 'admit-exact-existing'
  | 'admit-standard-open';

export type MuxChannelOpenIntentRow = {
  readonly isRexBackend: boolean;
  readonly hasIdentityDefined: boolean | undefined;
  readonly isIdentityNonBlank: boolean | undefined;
  readonly hasBackendDefined: boolean | undefined;
  readonly outcome: MuxChannelOpenIntentOutcome;
};


export interface MuxChannelOpenIntentChipInput {
  readonly terminalBackend?: TerminalBackendKind;
  readonly expectedSessionIdentity?: string;
}

export interface MuxChannelOpenIntentChipOutput {
  readonly outcome: MuxChannelOpenIntentOutcome;
  readonly failureReason: SessionMuxOpenIntentFailureReason | null;
  readonly existingOnly: boolean;
}

export const SESSION_MUX_OPEN_INTENT_CHIPS = networkWasmChip<typeof MUX_CHANNEL_OPEN_INTENT_ADMISSION_TABLE, MuxChannelOpenIntentChipInput, MuxChannelOpenIntentChipOutput>('android_session_session_mux_open_intent');;

// ---------------------------------------------------------------------------
// 2. Mux Channel Opened Frame Admission (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type MuxChannelOpenedAdmissionAction =
  | 'ignore-unknown-channel'
  | 'ignore-retired-exact'
  | 'reject-exact-mismatch'
  | 'accept-channel-opened';

export type MuxChannelOpenedAdmissionRow = {
  readonly hasResolvedSession: boolean;
  readonly requiresExactIdentity: boolean | undefined;
  readonly hasActiveExactAttempt: boolean | undefined;
  readonly exactIdentityMatches: boolean | undefined;
  readonly action: MuxChannelOpenedAdmissionAction;
};


export interface MuxChannelOpenedChipInput {
  readonly sessionId: string | null;
  readonly expectedSessionIdentity?: string;
  readonly terminalBackend?: TerminalBackendKind;
  readonly currentChannelId?: string | null;
  readonly currentChannelState?: 'opening' | 'open' | 'closing' | 'closed' | null;
  readonly frameChannelId: string;
  readonly replyStableId?: string;
}

export const SESSION_MUX_CHANNEL_OPENED_CHIPS = networkWasmChip<typeof MUX_CHANNEL_OPENED_ADMISSION_TABLE, MuxChannelOpenedChipInput, MuxChannelOpenedAdmissionAction>('android_session_session_mux_channel_opened');;

// ---------------------------------------------------------------------------
// 3. Mux Ready Channel Dispatch Gate (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type MuxReadyChannelDispatchAction =
  | 'fail-missing-priority-session'
  | 'fail-no-opening-channels'
  | 'activate-and-open-channels';

export type MuxReadyChannelDispatchRow = {
  readonly hasPrioritySessionId: boolean;
  readonly hasOpeningChannels: boolean | undefined;
  readonly action: MuxReadyChannelDispatchAction;
};


export interface MuxReadyChannelDispatchInput {
  readonly prioritySessionId: string | null;
  readonly openingChannelSessionIds: readonly string[];
}

export interface MuxReadyChannelDispatchOutput {
  readonly action: MuxReadyChannelDispatchAction;
  readonly resolvedPrioritySessionId: string | null;
  readonly failureMessage: string | null;
}

export const SESSION_MUX_READY_DISPATCH_CHIPS = networkWasmChip<typeof MUX_READY_CHANNEL_DISPATCH_GATE_TABLE, MuxReadyChannelDispatchInput, MuxReadyChannelDispatchOutput>('android_session_session_mux_ready_dispatch');;

export { MUX_CHANNEL_OPEN_INTENT_ADMISSION_TABLE, MUX_CHANNEL_OPENED_ADMISSION_TABLE, MUX_READY_CHANNEL_DISPATCH_GATE_TABLE };
