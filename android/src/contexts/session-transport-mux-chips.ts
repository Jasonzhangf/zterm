import {
  bindTypedChips,
  chip,
  decideRow,
  type CompositeChip,
} from '@zterm/shared';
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

export const SESSION_MUX_OPEN_INTENT_CHIPS: CompositeChip<
  typeof MUX_CHANNEL_OPEN_INTENT_ADMISSION_TABLE,
  MuxChannelOpenIntentChipInput,
  MuxChannelOpenIntentChipOutput
> = bindTypedChips(
  'session.mux_open_intent_admit.chips',
  'mux_open_intent_facts',
  'mux_open_intent_admission',
  [
    chip<
      typeof MUX_CHANNEL_OPEN_INTENT_ADMISSION_TABLE,
      MuxChannelOpenIntentChipInput,
      {
        readonly isRexBackend: boolean;
        readonly hasIdentityDefined: boolean;
        readonly isIdentityNonBlank: boolean;
        readonly hasBackendDefined: boolean;
      }
    >(
      'normalize_mux_open_intent',
      'mux_open_intent_facts',
      'normalized_mux_open_intent',
      'Pure',
      (_ctx, input) => ({
        isRexBackend: input.terminalBackend === 'rex',
        hasIdentityDefined: typeof input.expectedSessionIdentity === 'string',
        isIdentityNonBlank:
          typeof input.expectedSessionIdentity === 'string'
          && input.expectedSessionIdentity.trim().length > 0,
        hasBackendDefined: Boolean(input.terminalBackend),
      }),
    ),
    chip<
      typeof MUX_CHANNEL_OPEN_INTENT_ADMISSION_TABLE,
      {
        readonly isRexBackend: boolean;
        readonly hasIdentityDefined: boolean;
        readonly isIdentityNonBlank: boolean;
        readonly hasBackendDefined: boolean;
      },
      MuxChannelOpenIntentChipOutput
    >(
      'decide_mux_open_intent_admission',
      'normalized_mux_open_intent',
      'mux_open_intent_admission',
      'Pure',
      (table, facts) => {
        const row = decideRow(table, (candidate) => (
          candidate.isRexBackend === facts.isRexBackend
          && (
            candidate.hasIdentityDefined === undefined
            || candidate.hasIdentityDefined === facts.hasIdentityDefined
          )
          && (
            candidate.isIdentityNonBlank === undefined
            || candidate.isIdentityNonBlank === facts.isIdentityNonBlank
          )
          && (
            candidate.hasBackendDefined === undefined
            || candidate.hasBackendDefined === facts.hasBackendDefined
          )
        ));
        const failureReason: SessionMuxOpenIntentFailureReason | null =
          row.outcome === 'reject-rex-missing-identity'
            ? 'missing-identity'
            : row.outcome === 'reject-blank-identity'
              ? 'blank-identity'
              : row.outcome === 'reject-missing-backend'
                ? 'missing-backend'
                : null;
        return {
          outcome: row.outcome,
          failureReason,
          existingOnly: row.outcome === 'admit-exact-existing',
        };
      },
    ),
  ],
);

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

export const SESSION_MUX_CHANNEL_OPENED_CHIPS: CompositeChip<
  typeof MUX_CHANNEL_OPENED_ADMISSION_TABLE,
  MuxChannelOpenedChipInput,
  MuxChannelOpenedAdmissionAction
> = bindTypedChips(
  'session.mux_channel_opened_admit.chips',
  'mux_channel_opened_frame',
  'mux_channel_opened_admission',
  [
    chip<
      typeof MUX_CHANNEL_OPENED_ADMISSION_TABLE,
      MuxChannelOpenedChipInput,
      {
        readonly hasResolvedSession: boolean;
        readonly requiresExactIdentity: boolean;
        readonly hasActiveExactAttempt: boolean;
        readonly exactIdentityMatches: boolean;
      }
    >(
      'inspect_opened_channel_identity',
      'mux_channel_opened_frame',
      'normalized_opened_channel_facts',
      'Pure',
      (_ctx, input) => {
        const hasResolvedSession = Boolean(input.sessionId);
        const requiresExactIdentity = Boolean(
          typeof input.expectedSessionIdentity === 'string' && input.terminalBackend,
        );
        const hasActiveExactAttempt = Boolean(
          requiresExactIdentity
          && input.currentChannelId === input.frameChannelId
          && input.currentChannelState === 'opening',
        );
        const exactIdentityMatches =
          requiresExactIdentity && input.replyStableId === input.expectedSessionIdentity;
        return {
          hasResolvedSession,
          requiresExactIdentity,
          hasActiveExactAttempt,
          exactIdentityMatches,
        };
      },
    ),
    chip<
      typeof MUX_CHANNEL_OPENED_ADMISSION_TABLE,
      {
        readonly hasResolvedSession: boolean;
        readonly requiresExactIdentity: boolean;
        readonly hasActiveExactAttempt: boolean;
        readonly exactIdentityMatches: boolean;
      },
      MuxChannelOpenedAdmissionAction
    >(
      'decide_opened_channel_admission',
      'normalized_opened_channel_facts',
      'mux_channel_opened_admission',
      'Pure',
      (table, facts) => decideRow(table, (row) => (
        row.hasResolvedSession === facts.hasResolvedSession
        && (
          row.requiresExactIdentity === undefined
          || row.requiresExactIdentity === facts.requiresExactIdentity
        )
        && (
          row.hasActiveExactAttempt === undefined
          || row.hasActiveExactAttempt === facts.hasActiveExactAttempt
        )
        && (
          row.exactIdentityMatches === undefined
          || row.exactIdentityMatches === facts.exactIdentityMatches
        )
      )).action,
    ),
  ],
);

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

export const SESSION_MUX_READY_DISPATCH_CHIPS: CompositeChip<
  typeof MUX_READY_CHANNEL_DISPATCH_GATE_TABLE,
  MuxReadyChannelDispatchInput,
  MuxReadyChannelDispatchOutput
> = bindTypedChips(
  'session.mux_ready_dispatch_gate.chips',
  'mux_ready_channel_context',
  'mux_ready_dispatch_decision',
  [
    chip<
      typeof MUX_READY_CHANNEL_DISPATCH_GATE_TABLE,
      MuxReadyChannelDispatchInput,
      {
        readonly trimmedPriorityId: string;
        readonly hasPrioritySessionId: boolean;
        readonly hasOpeningChannels: boolean;
        readonly firstOpeningId: string | null;
        readonly matchedPriorityId: string | null;
      }
    >(
      'inspect_mux_ready_channels',
      'mux_ready_channel_context',
      'normalized_mux_ready_facts',
      'Pure',
      (_ctx, input) => {
        const trimmedPriorityId = input.prioritySessionId?.trim() || '';
        const matchedPriorityId =
          trimmedPriorityId && input.openingChannelSessionIds.includes(trimmedPriorityId)
            ? trimmedPriorityId
            : null;
        return {
          trimmedPriorityId,
          hasPrioritySessionId: trimmedPriorityId.length > 0,
          hasOpeningChannels:
            Boolean(matchedPriorityId) || input.openingChannelSessionIds.length > 0,
          firstOpeningId: input.openingChannelSessionIds[0] || null,
          matchedPriorityId,
        };
      },
    ),
    chip<
      typeof MUX_READY_CHANNEL_DISPATCH_GATE_TABLE,
      {
        readonly trimmedPriorityId: string;
        readonly hasPrioritySessionId: boolean;
        readonly hasOpeningChannels: boolean;
        readonly firstOpeningId: string | null;
        readonly matchedPriorityId: string | null;
      },
      MuxReadyChannelDispatchOutput
    >(
      'decide_mux_ready_dispatch_gate',
      'normalized_mux_ready_facts',
      'mux_ready_dispatch_decision',
      'Pure',
      (table, facts) => {
        const row = decideRow(table, (candidate) => (
          candidate.hasPrioritySessionId === facts.hasPrioritySessionId
          && (
            candidate.hasOpeningChannels === undefined
            || candidate.hasOpeningChannels === facts.hasOpeningChannels
          )
        ));
        return {
          action: row.action,
          resolvedPrioritySessionId: facts.matchedPriorityId || facts.firstOpeningId,
          failureMessage:
            row.action === 'fail-missing-priority-session'
              ? 'missing active session for terminal mux channel priority'
              : row.action === 'fail-no-opening-channels'
                ? 'active session is not opening on terminal mux target'
                : null,
        };
      },
    ),
  ],
);
