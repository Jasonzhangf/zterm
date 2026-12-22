// @policy-table
import { evalNetworkWasm } from '@zterm/shared';

interface WasmSessionChip<TTable, THotInput, TOutput> {
  run(table: TTable, input: THotInput): TOutput;
}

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

export const REMOTE_WINDOW_TRANSPORT_POLL_CHIPS: WasmSessionChip<readonly RemoteWindowTransportPollRow[], RemoteWindowTransportPollHotInput, RemoteWindowTransportPollOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: readonly RemoteWindowTransportPollRow[]; input: RemoteWindowTransportPollHotInput }, RemoteWindowTransportPollOutput>('android_session_remote_window_transport_poll', { table, input });
  },
};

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
      routeKey: 'all',
    },
  ]);

export interface RemoteWindowMediaIceRouteHotInput {
  readonly requestedIcePolicy?: string | null;
  readonly wsDiagnosticPath?: string | null;
  readonly sessionResolvedPath?: string | null;
}

export const REMOTE_WINDOW_MEDIA_ICE_ROUTE_CHIPS: WasmSessionChip<readonly RemoteWindowMediaIceRouteRow[], RemoteWindowMediaIceRouteHotInput, RemoteWindowMediaIceRouteKey> = {
  run(table, input) {
    return evalNetworkWasm<{ table: readonly RemoteWindowMediaIceRouteRow[]; input: RemoteWindowMediaIceRouteHotInput }, RemoteWindowMediaIceRouteKey>('android_session_remote_window_media_ice_route', { table, input });
  },
};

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

export interface RemoteWindowStreamStartPreflightOutput {
  readonly action: RemoteWindowStreamStartPreflightAction;
  readonly targetSessionId: string;
  readonly streamId: string;
  readonly mediaPlan: 'overview-plus-focus' | 'single-focus';
  readonly errorMessage: string | null;
}

export const REMOTE_WINDOW_STREAM_START_PREFLIGHT_CHIPS: WasmSessionChip<readonly RemoteWindowStreamStartPreflightRow[], RemoteWindowStreamStartPreflightHotInput, RemoteWindowStreamStartPreflightOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: readonly RemoteWindowStreamStartPreflightRow[]; input: RemoteWindowStreamStartPreflightHotInput }, RemoteWindowStreamStartPreflightOutput>('android_session_remote_window_stream_start_preflight', { table, input });
  },
};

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


export const REMOTE_WINDOW_PAYLOAD_ENVELOPE_CHIPS: WasmSessionChip<readonly RemoteWindowPayloadEnvelopeRow[], RemoteWindowPayloadEnvelopeHotInput, RemoteWindowPayloadEnvelopeAction> = {
  run(table, input) {
    return evalNetworkWasm<{ table: readonly RemoteWindowPayloadEnvelopeRow[]; input: RemoteWindowPayloadEnvelopeHotInput }, RemoteWindowPayloadEnvelopeAction>('android_session_remote_window_payload_envelope', { table, input });
  },
};
