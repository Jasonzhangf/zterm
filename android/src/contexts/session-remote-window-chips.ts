import {
  bindTypedChips,
  chip,
  decideRow,
  type CompositeChip,
} from '@zterm/shared';

// ---------------------------------------------------------------------------
// 1. Remote Window Transport Poll Policy
//    Chip Spec §2.1 Cold Slot = readonly RemoteWindowTransportPollRow[]
// ---------------------------------------------------------------------------

export type RemoteWindowTransportPollAction =
  | 'return-open-socket'
  | 'rethrow-not-awaitable'
  | 'rethrow-deadline-expired'
  | 'sleep-and-retry';

export interface RemoteWindowTransportPollRow {
  readonly hasOpenSocket: boolean;
  readonly isResourceAwaitable: boolean | undefined;
  readonly deadlineExpired: boolean | undefined;
  readonly action: RemoteWindowTransportPollAction;
}

// @table:decisions module=session_remote_window_chips object=RemoteWindowTransportPollPolicy
export const REMOTE_WINDOW_TRANSPORT_POLL_TABLE: readonly RemoteWindowTransportPollRow[] =
  Object.freeze([
    {
      hasOpenSocket: true,
      isResourceAwaitable: undefined,
      deadlineExpired: undefined,
      action: 'return-open-socket',
    },
    {
      hasOpenSocket: false,
      isResourceAwaitable: false,
      deadlineExpired: undefined,
      action: 'rethrow-not-awaitable',
    },
    {
      hasOpenSocket: false,
      isResourceAwaitable: true,
      deadlineExpired: true,
      action: 'rethrow-deadline-expired',
    },
    {
      hasOpenSocket: false,
      isResourceAwaitable: true,
      deadlineExpired: false,
      action: 'sleep-and-retry',
    },
  ]);

export interface RemoteWindowTransportPollHotInput {
  readonly hasOpenSocket: boolean;
  readonly hasResource: boolean;
  readonly hasTerminalSocket: boolean;
  readonly terminalSocketReadyState?: number | null;
  readonly hasTargetSocket: boolean;
  readonly targetSocketReadyState?: number | null;
  readonly currentMs: number;
  readonly deadlineMs: number;
  readonly pollIntervalMs: number;
}

interface ClassifiedRemoteWindowTransportPollFacts {
  readonly hasOpenSocket: boolean;
  readonly isResourceAwaitable: boolean;
  readonly deadlineExpired: boolean;
  readonly sleepMs: number;
}

export interface RemoteWindowTransportPollOutput {
  readonly action: RemoteWindowTransportPollAction;
  readonly sleepMs: number;
}

export const REMOTE_WINDOW_TRANSPORT_POLL_CHIPS: CompositeChip<
  readonly RemoteWindowTransportPollRow[],
  RemoteWindowTransportPollHotInput,
  RemoteWindowTransportPollOutput
> = bindTypedChips(
  'session_remote_window.transport_poll.chips',
  'remote_window_transport_poll_facts',
  'remote_window_transport_poll_plan',
  [
    chip<
      readonly RemoteWindowTransportPollRow[],
      RemoteWindowTransportPollHotInput,
      ClassifiedRemoteWindowTransportPollFacts
    >(
      'classify_remote_window_transport_poll_facts',
      'remote_window_transport_poll_facts',
      'classified_remote_window_transport_poll_facts',
      'Pure',
      (_table, input) => {
        const isResourceAwaitable = !input.hasResource
          ? false
          : input.hasTerminalSocket
            ? input.terminalSocketReadyState === 0
            : input.hasTargetSocket && input.targetSocketReadyState === 0;
        const remainingMs = input.deadlineMs - input.currentMs;
        return {
          hasOpenSocket: input.hasOpenSocket,
          isResourceAwaitable,
          deadlineExpired: input.currentMs >= input.deadlineMs,
          sleepMs:
            remainingMs > 0
              ? Math.min(
                  Math.max(1, Math.floor(input.pollIntervalMs)),
                  Math.max(1, Math.floor(remainingMs)),
                )
              : 0,
        };
      },
    ),
    chip<
      readonly RemoteWindowTransportPollRow[],
      ClassifiedRemoteWindowTransportPollFacts,
      RemoteWindowTransportPollOutput
    >(
      'decide_remote_window_transport_poll_action',
      'classified_remote_window_transport_poll_facts',
      'remote_window_transport_poll_plan',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.hasOpenSocket === facts.hasOpenSocket
            && (
              candidate.isResourceAwaitable === undefined
              || candidate.isResourceAwaitable === facts.isResourceAwaitable
            )
            && (
              candidate.deadlineExpired === undefined
              || candidate.deadlineExpired === facts.deadlineExpired
            ),
        );
        return {
          action: row.action,
          sleepMs: row.action === 'sleep-and-retry' ? facts.sleepMs : 0,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 2. Remote Window Media ICE Route Policy
//    Chip Spec §2.1 Cold Slot = readonly RemoteWindowMediaIceRouteRow[]
// ---------------------------------------------------------------------------

export type RemoteWindowMediaIceRouteKey = 'relay' | 'direct' | 'all' | 'host';

export interface RemoteWindowMediaIceRouteRow {
  readonly isExplicitRelayPolicy: boolean;
  readonly isRtcDirectPath: boolean | undefined;
  readonly isExplicitAllPolicy: boolean | undefined;
  readonly isRtcRelayPath: boolean | undefined;
  readonly routeKey: RemoteWindowMediaIceRouteKey;
}

// @table:decisions module=session_remote_window_chips object=RemoteWindowMediaIceRoutePolicy
export const REMOTE_WINDOW_MEDIA_ICE_ROUTE_TABLE: readonly RemoteWindowMediaIceRouteRow[] =
  Object.freeze([
    {
      isExplicitRelayPolicy: true,
      isRtcDirectPath: undefined,
      isExplicitAllPolicy: undefined,
      isRtcRelayPath: undefined,
      routeKey: 'relay',
    },
    {
      isExplicitRelayPolicy: false,
      isRtcDirectPath: true,
      isExplicitAllPolicy: undefined,
      isRtcRelayPath: undefined,
      routeKey: 'direct',
    },
    {
      isExplicitRelayPolicy: false,
      isRtcDirectPath: false,
      isExplicitAllPolicy: true,
      isRtcRelayPath: undefined,
      routeKey: 'all',
    },
    {
      isExplicitRelayPolicy: false,
      isRtcDirectPath: false,
      isExplicitAllPolicy: false,
      isRtcRelayPath: true,
      routeKey: 'relay',
    },
    {
      isExplicitRelayPolicy: false,
      isRtcDirectPath: false,
      isExplicitAllPolicy: false,
      isRtcRelayPath: false,
      routeKey: 'host',
    },
  ]);

export interface RemoteWindowMediaIceRouteHotInput {
  readonly requestedIcePolicy?: string | null;
  readonly wsDiagnosticPath?: string | null;
  readonly sessionResolvedPath?: string | null;
}

interface ClassifiedRemoteWindowMediaIceRouteFacts {
  readonly isExplicitRelayPolicy: boolean;
  readonly isRtcDirectPath: boolean;
  readonly isExplicitAllPolicy: boolean;
  readonly isRtcRelayPath: boolean;
}

export const REMOTE_WINDOW_MEDIA_ICE_ROUTE_CHIPS: CompositeChip<
  readonly RemoteWindowMediaIceRouteRow[],
  RemoteWindowMediaIceRouteHotInput,
  RemoteWindowMediaIceRouteKey
> = bindTypedChips(
  'session_remote_window.media_ice_route.chips',
  'remote_window_media_ice_facts',
  'remote_window_media_ice_route_key',
  [
    chip<
      readonly RemoteWindowMediaIceRouteRow[],
      RemoteWindowMediaIceRouteHotInput,
      ClassifiedRemoteWindowMediaIceRouteFacts
    >(
      'classify_remote_window_media_ice_facts',
      'remote_window_media_ice_facts',
      'classified_remote_window_media_ice_facts',
      'Pure',
      (_table, input) => {
        const resolvedPath = input.wsDiagnosticPath || input.sessionResolvedPath || '';
        return {
          isExplicitRelayPolicy: input.requestedIcePolicy === 'relay',
          isRtcDirectPath: resolvedPath === 'rtc-direct',
          isExplicitAllPolicy: input.requestedIcePolicy === 'all',
          isRtcRelayPath: resolvedPath === 'rtc-relay',
        };
      },
    ),
    chip<
      readonly RemoteWindowMediaIceRouteRow[],
      ClassifiedRemoteWindowMediaIceRouteFacts,
      RemoteWindowMediaIceRouteKey
    >(
      'decide_remote_window_media_ice_route_key',
      'classified_remote_window_media_ice_facts',
      'remote_window_media_ice_route_key',
      'Pure',
      (table, facts) =>
        decideRow(
          table,
          (candidate) =>
            candidate.isExplicitRelayPolicy === facts.isExplicitRelayPolicy
            && (
              candidate.isRtcDirectPath === undefined
              || candidate.isRtcDirectPath === facts.isRtcDirectPath
            )
            && (
              candidate.isExplicitAllPolicy === undefined
              || candidate.isExplicitAllPolicy === facts.isExplicitAllPolicy
            )
            && (
              candidate.isRtcRelayPath === undefined
              || candidate.isRtcRelayPath === facts.isRtcRelayPath
            ),
        ).routeKey,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 3. Remote Window Stream Start Preflight Policy
//    Chip Spec §2.1 Cold Slot = readonly RemoteWindowStreamStartPreflightRow[]
// ---------------------------------------------------------------------------

export type RemoteWindowStreamStartPreflightAction =
  | 'reject-missing-ids'
  | 'reject-missing-turn-server'
  | 'admit-stream-start';

export interface RemoteWindowStreamStartPreflightRow {
  readonly hasRequiredIds: boolean;
  readonly missingRequiredTurnServer: boolean | undefined;
  readonly hasCompositeWindows: boolean | undefined;
  readonly action: RemoteWindowStreamStartPreflightAction;
  readonly mediaPlan: 'overview-plus-focus' | 'single-focus';
  readonly errorMessage: string | null;
}

// @table:decisions module=session_remote_window_chips object=RemoteWindowStreamStartPreflight
export const REMOTE_WINDOW_STREAM_START_PREFLIGHT_TABLE: readonly RemoteWindowStreamStartPreflightRow[] =
  Object.freeze([
    {
      hasRequiredIds: false,
      missingRequiredTurnServer: undefined,
      hasCompositeWindows: undefined,
      action: 'reject-missing-ids',
      mediaPlan: 'single-focus',
      errorMessage: 'Remote window stream start requires sessionId and streamId',
    },
    {
      hasRequiredIds: true,
      missingRequiredTurnServer: true,
      hasCompositeWindows: undefined,
      action: 'reject-missing-turn-server',
      mediaPlan: 'single-focus',
      errorMessage: '仅中继串流需要配置 TURN 服务器',
    },
    {
      hasRequiredIds: true,
      missingRequiredTurnServer: false,
      hasCompositeWindows: true,
      action: 'admit-stream-start',
      mediaPlan: 'overview-plus-focus',
      errorMessage: null,
    },
    {
      hasRequiredIds: true,
      missingRequiredTurnServer: false,
      hasCompositeWindows: false,
      action: 'admit-stream-start',
      mediaPlan: 'single-focus',
      errorMessage: null,
    },
  ]);

export interface RemoteWindowStreamStartPreflightHotInput {
  readonly rawSessionId: string;
  readonly rawStreamId: string;
  readonly effectiveIcePolicy: 'all' | 'relay';
  readonly hasTurnServerUrl: boolean;
  readonly compositeWindowCount: number;
}

interface ClassifiedRemoteWindowStreamStartPreflightFacts {
  readonly targetSessionId: string;
  readonly streamId: string;
  readonly hasRequiredIds: boolean;
  readonly missingRequiredTurnServer: boolean;
  readonly hasCompositeWindows: boolean;
}

export interface RemoteWindowStreamStartPreflightOutput {
  readonly action: RemoteWindowStreamStartPreflightAction;
  readonly targetSessionId: string;
  readonly streamId: string;
  readonly mediaPlan: 'overview-plus-focus' | 'single-focus';
  readonly errorMessage: string | null;
}

export const REMOTE_WINDOW_STREAM_START_PREFLIGHT_CHIPS: CompositeChip<
  readonly RemoteWindowStreamStartPreflightRow[],
  RemoteWindowStreamStartPreflightHotInput,
  RemoteWindowStreamStartPreflightOutput
> = bindTypedChips(
  'session_remote_window.stream_start_preflight.chips',
  'remote_window_stream_start_preflight_facts',
  'remote_window_stream_start_preflight_plan',
  [
    chip<
      readonly RemoteWindowStreamStartPreflightRow[],
      RemoteWindowStreamStartPreflightHotInput,
      ClassifiedRemoteWindowStreamStartPreflightFacts
    >(
      'classify_remote_window_stream_start_preflight',
      'remote_window_stream_start_preflight_facts',
      'classified_remote_window_stream_start_preflight_facts',
      'Pure',
      (_table, input) => {
        const targetSessionId = input.rawSessionId.trim();
        const streamId = input.rawStreamId.trim();
        return {
          targetSessionId,
          streamId,
          hasRequiredIds: targetSessionId.length > 0 && streamId.length > 0,
          missingRequiredTurnServer:
            input.effectiveIcePolicy === 'relay' && !input.hasTurnServerUrl,
          hasCompositeWindows: input.compositeWindowCount > 0,
        };
      },
    ),
    chip<
      readonly RemoteWindowStreamStartPreflightRow[],
      ClassifiedRemoteWindowStreamStartPreflightFacts,
      RemoteWindowStreamStartPreflightOutput
    >(
      'decide_remote_window_stream_start_preflight',
      'classified_remote_window_stream_start_preflight_facts',
      'remote_window_stream_start_preflight_plan',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.hasRequiredIds === facts.hasRequiredIds
            && (
              candidate.missingRequiredTurnServer === undefined
              || candidate.missingRequiredTurnServer === facts.missingRequiredTurnServer
            )
            && (
              candidate.hasCompositeWindows === undefined
              || candidate.hasCompositeWindows === facts.hasCompositeWindows
            ),
        );
        return {
          action: row.action,
          targetSessionId: facts.targetSessionId,
          streamId: facts.streamId,
          mediaPlan: row.mediaPlan,
          errorMessage: row.errorMessage,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 4. Remote Window Target Envelope Wrapping Policy
//    Chip Spec §2.1 Cold Slot = readonly RemoteWindowPayloadEnvelopeRow[]
// ---------------------------------------------------------------------------

export type RemoteWindowPayloadEnvelopeAction =
  | 'wrap-mux-target-message'
  | 'passthrough-raw-payload';

export interface RemoteWindowPayloadEnvelopeRow {
  readonly isStringPayload: boolean;
  readonly hasNonEmptyType: boolean | undefined;
  readonly isMuxPrefixedType: boolean | undefined;
  readonly action: RemoteWindowPayloadEnvelopeAction;
}

// @table:decisions module=session_remote_window_chips object=RemoteWindowTargetEnvelopePolicy
export const REMOTE_WINDOW_PAYLOAD_ENVELOPE_TABLE: readonly RemoteWindowPayloadEnvelopeRow[] =
  Object.freeze([
    {
      isStringPayload: false,
      hasNonEmptyType: undefined,
      isMuxPrefixedType: undefined,
      action: 'passthrough-raw-payload',
    },
    {
      isStringPayload: true,
      hasNonEmptyType: false,
      isMuxPrefixedType: undefined,
      action: 'passthrough-raw-payload',
    },
    {
      isStringPayload: true,
      hasNonEmptyType: true,
      isMuxPrefixedType: true,
      action: 'passthrough-raw-payload',
    },
    {
      isStringPayload: true,
      hasNonEmptyType: true,
      isMuxPrefixedType: false,
      action: 'wrap-mux-target-message',
    },
  ]);

export interface RemoteWindowPayloadEnvelopeHotInput {
  readonly isStringPayload: boolean;
  readonly parsedJsonType: string | null;
}

interface ClassifiedRemoteWindowPayloadEnvelopeFacts {
  readonly isStringPayload: boolean;
  readonly hasNonEmptyType: boolean;
  readonly isMuxPrefixedType: boolean;
}

export const REMOTE_WINDOW_PAYLOAD_ENVELOPE_CHIPS: CompositeChip<
  readonly RemoteWindowPayloadEnvelopeRow[],
  RemoteWindowPayloadEnvelopeHotInput,
  RemoteWindowPayloadEnvelopeAction
> = bindTypedChips(
  'session_remote_window.payload_envelope.chips',
  'remote_window_payload_envelope_facts',
  'remote_window_payload_envelope_action',
  [
    chip<
      readonly RemoteWindowPayloadEnvelopeRow[],
      RemoteWindowPayloadEnvelopeHotInput,
      ClassifiedRemoteWindowPayloadEnvelopeFacts
    >(
      'classify_remote_window_payload_envelope_facts',
      'remote_window_payload_envelope_facts',
      'classified_remote_window_payload_envelope_facts',
      'Pure',
      (_table, input) => {
        const hasNonEmptyType =
          typeof input.parsedJsonType === 'string' && input.parsedJsonType.length > 0;
        return {
          isStringPayload: input.isStringPayload,
          hasNonEmptyType,
          isMuxPrefixedType:
            hasNonEmptyType && input.parsedJsonType!.startsWith('mux-'),
        };
      },
    ),
    chip<
      readonly RemoteWindowPayloadEnvelopeRow[],
      ClassifiedRemoteWindowPayloadEnvelopeFacts,
      RemoteWindowPayloadEnvelopeAction
    >(
      'decide_remote_window_payload_envelope_action',
      'classified_remote_window_payload_envelope_facts',
      'remote_window_payload_envelope_action',
      'Pure',
      (table, facts) =>
        decideRow(
          table,
          (candidate) =>
            candidate.isStringPayload === facts.isStringPayload
            && (
              candidate.hasNonEmptyType === undefined
              || candidate.hasNonEmptyType === facts.hasNonEmptyType
            )
            && (
              candidate.isMuxPrefixedType === undefined
              || candidate.isMuxPrefixedType === facts.isMuxPrefixedType
            ),
        ).action,
    ),
  ],
);
