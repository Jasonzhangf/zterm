// @policy-table
import { evalNetworkWasm } from '@zterm/shared';

interface WasmSessionChip<TTable, THotInput, TOutput> {
  run(table: TTable, input: THotInput): TOutput;
}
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

// @table:decisions module=session_transport_mux_chips object=MuxChannelOpenIntentAdmission
export const MUX_CHANNEL_OPEN_INTENT_ADMISSION_TABLE: readonly MuxChannelOpenIntentRow[] = Object.freeze([
  {
    isRexBackend: true,
    hasIdentityDefined: false,
    isIdentityNonBlank: undefined,
    hasBackendDefined: undefined,
    outcome: 'reject-rex-missing-identity',
  },
  {
    isRexBackend: true,
    hasIdentityDefined: true,
    isIdentityNonBlank: false,
    hasBackendDefined: undefined,
    outcome: 'reject-rex-missing-identity',
  },
  {
    isRexBackend: true,
    hasIdentityDefined: true,
    isIdentityNonBlank: true,
    hasBackendDefined: true,
    outcome: 'admit-exact-existing',
  },
  {
    isRexBackend: false,
    hasIdentityDefined: false,
    isIdentityNonBlank: undefined,
    hasBackendDefined: undefined,
    outcome: 'admit-standard-open',
  },
  {
    isRexBackend: false,
    hasIdentityDefined: true,
    isIdentityNonBlank: false,
    hasBackendDefined: undefined,
    outcome: 'reject-blank-identity',
  },
  {
    isRexBackend: false,
    hasIdentityDefined: true,
    isIdentityNonBlank: true,
    hasBackendDefined: false,
    outcome: 'reject-missing-backend',
  },
  {
    isRexBackend: false,
    hasIdentityDefined: true,
    isIdentityNonBlank: true,
    hasBackendDefined: true,
    outcome: 'admit-exact-existing',
  },]);

export interface MuxChannelOpenIntentChipInput {
  readonly terminalBackend?: TerminalBackendKind;
  readonly expectedSessionIdentity?: string;
}

export interface MuxChannelOpenIntentChipOutput {
  readonly outcome: MuxChannelOpenIntentOutcome;
  readonly failureReason: SessionMuxOpenIntentFailureReason | null;
  readonly existingOnly: boolean;
}

export const SESSION_MUX_OPEN_INTENT_CHIPS: WasmSessionChip<typeof MUX_CHANNEL_OPEN_INTENT_ADMISSION_TABLE, MuxChannelOpenIntentChipInput, MuxChannelOpenIntentChipOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: typeof MUX_CHANNEL_OPEN_INTENT_ADMISSION_TABLE; input: MuxChannelOpenIntentChipInput }, MuxChannelOpenIntentChipOutput>('android_session_session_mux_open_intent', { table, input });
  },
};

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

// @table:decisions module=session_transport_mux_chips object=MuxChannelOpenedAdmission
export const MUX_CHANNEL_OPENED_ADMISSION_TABLE: readonly MuxChannelOpenedAdmissionRow[] = Object.freeze([
  {
    hasResolvedSession: false,
    requiresExactIdentity: undefined,
    hasActiveExactAttempt: undefined,
    exactIdentityMatches: undefined,
    action: 'ignore-unknown-channel',
  },
  {
    hasResolvedSession: true,
    requiresExactIdentity: false,
    hasActiveExactAttempt: undefined,
    exactIdentityMatches: undefined,
    action: 'accept-channel-opened',
  },
  {
    hasResolvedSession: true,
    requiresExactIdentity: true,
    hasActiveExactAttempt: false,
    exactIdentityMatches: undefined,
    action: 'ignore-retired-exact',
  },
  {
    hasResolvedSession: true,
    requiresExactIdentity: true,
    hasActiveExactAttempt: true,
    exactIdentityMatches: false,
    action: 'reject-exact-mismatch',
  },
  {
    hasResolvedSession: true,
    requiresExactIdentity: true,
    hasActiveExactAttempt: true,
    exactIdentityMatches: true,
    action: 'accept-channel-opened',
  },]);

export interface MuxChannelOpenedChipInput {
  readonly sessionId: string | null;
  readonly expectedSessionIdentity?: string;
  readonly terminalBackend?: TerminalBackendKind;
  readonly currentChannelId?: string | null;
  readonly currentChannelState?: 'opening' | 'open' | 'closing' | 'closed' | null;
  readonly frameChannelId: string;
  readonly replyStableId?: string;
}

export const SESSION_MUX_CHANNEL_OPENED_CHIPS: WasmSessionChip<typeof MUX_CHANNEL_OPENED_ADMISSION_TABLE, MuxChannelOpenedChipInput, MuxChannelOpenedAdmissionAction> = {
  run(table, input) {
    return evalNetworkWasm<{ table: typeof MUX_CHANNEL_OPENED_ADMISSION_TABLE; input: MuxChannelOpenedChipInput }, MuxChannelOpenedAdmissionAction>('android_session_session_mux_channel_opened', { table, input });
  },
};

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

// @table:decisions module=session_transport_mux_chips object=MuxReadyChannelDispatchGate
export const MUX_READY_CHANNEL_DISPATCH_GATE_TABLE: readonly MuxReadyChannelDispatchRow[] = Object.freeze([
  {
    hasPrioritySessionId: false,
    hasOpeningChannels: undefined,
    action: 'fail-missing-priority-session',
  },
  {
    hasPrioritySessionId: true,
    hasOpeningChannels: false,
    action: 'fail-no-opening-channels',
  },
  {
    hasPrioritySessionId: true,
    hasOpeningChannels: true,
    action: 'activate-and-open-channels',
  },]);

export interface MuxReadyChannelDispatchInput {
  readonly prioritySessionId: string | null;
  readonly openingChannelSessionIds: readonly string[];
}

export interface MuxReadyChannelDispatchOutput {
  readonly action: MuxReadyChannelDispatchAction;
  readonly resolvedPrioritySessionId: string | null;
  readonly failureMessage: string | null;
}

export const SESSION_MUX_READY_DISPATCH_CHIPS: WasmSessionChip<typeof MUX_READY_CHANNEL_DISPATCH_GATE_TABLE, MuxReadyChannelDispatchInput, MuxReadyChannelDispatchOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: typeof MUX_READY_CHANNEL_DISPATCH_GATE_TABLE; input: MuxReadyChannelDispatchInput }, MuxReadyChannelDispatchOutput>('android_session_session_mux_ready_dispatch', { table, input });
  },
};
