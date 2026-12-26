import { REMOTE_WINDOW_TRANSPORT_POLL_TABLE, REMOTE_WINDOW_MEDIA_ICE_ROUTE_TABLE, REMOTE_WINDOW_STREAM_START_PREFLIGHT_TABLE, REMOTE_WINDOW_PAYLOAD_ENVELOPE_TABLE } from './session-remote-window-chips.tables.generated';
// @policy-table
import { networkWasmChip } from '@zterm/shared';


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


export interface RemoteWindowTransportPollHotInput {
  readonly hasOpenSocket: boolean;
  readonly probePending?: boolean;
  readonly hasResource: boolean;
  readonly hasTerminalSocket: boolean;
  readonly terminalSocketReadyState?: number | null;
  readonly hasTargetSocket: boolean;
  readonly targetSocketReadyState?: number | null;
  readonly currentMs: number;
  readonly deadlineMs: number;
  readonly pollIntervalMs: number;
}

export interface RemoteWindowTransportPollOutput {
  readonly action: RemoteWindowTransportPollAction;
  readonly sleepMs: number;
}

export const REMOTE_WINDOW_TRANSPORT_POLL_CHIPS = networkWasmChip<readonly RemoteWindowTransportPollRow[], RemoteWindowTransportPollHotInput, RemoteWindowTransportPollOutput>('android_session_remote_window_transport_poll');;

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


export interface RemoteWindowMediaIceRouteHotInput {
  readonly requestedIcePolicy?: string | null;
  readonly wsDiagnosticPath?: string | null;
  readonly sessionResolvedPath?: string | null;
}

export const REMOTE_WINDOW_MEDIA_ICE_ROUTE_CHIPS = networkWasmChip<readonly RemoteWindowMediaIceRouteRow[], RemoteWindowMediaIceRouteHotInput, RemoteWindowMediaIceRouteKey>('android_session_remote_window_media_ice_route');;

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


export interface RemoteWindowStreamStartPreflightHotInput {
  readonly rawSessionId: string;
  readonly rawStreamId: string;
  readonly effectiveIcePolicy: 'all' | 'relay';
  readonly hasTurnServerUrl: boolean;
  readonly compositeWindowCount: number;
}

export interface RemoteWindowStreamStartPreflightOutput {
  readonly action: RemoteWindowStreamStartPreflightAction;
  readonly targetSessionId: string;
  readonly streamId: string;
  readonly mediaPlan: 'overview-plus-focus' | 'single-focus';
  readonly errorMessage: string | null;
}

export const REMOTE_WINDOW_STREAM_START_PREFLIGHT_CHIPS = networkWasmChip<readonly RemoteWindowStreamStartPreflightRow[], RemoteWindowStreamStartPreflightHotInput, RemoteWindowStreamStartPreflightOutput>('android_session_remote_window_stream_start_preflight');;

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


export interface RemoteWindowPayloadEnvelopeHotInput {
  readonly isStringPayload: boolean;
  readonly parsedJsonType: string | null;
}


export const REMOTE_WINDOW_PAYLOAD_ENVELOPE_CHIPS = networkWasmChip<readonly RemoteWindowPayloadEnvelopeRow[], RemoteWindowPayloadEnvelopeHotInput, RemoteWindowPayloadEnvelopeAction>('android_session_remote_window_payload_envelope');;

export { REMOTE_WINDOW_TRANSPORT_POLL_TABLE, REMOTE_WINDOW_MEDIA_ICE_ROUTE_TABLE, REMOTE_WINDOW_STREAM_START_PREFLIGHT_TABLE, REMOTE_WINDOW_PAYLOAD_ENVELOPE_TABLE };
