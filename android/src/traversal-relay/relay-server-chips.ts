import { RELAY_HTTP_AUTH_GATE_TABLE, RELAY_HOST_REGISTRATION_TABLE, RELAY_CLIENT_PEER_ADMIT_TABLE, RELAY_HOST_ENVELOPE_ROUTE_TABLE, RELAY_SERVER_WAVE3_OBJECTS, RELAY_SERVER_WAVE3_RELATIONS, RELAY_UPDATE_STATIC_SERVE_TABLE, RELAY_DEVICE_STREAM_FRAME_POLICY_TABLE, RELAY_CLIENT_SIGNAL_FORWARD_TABLE } from './relay-server-chips.tables.generated';
// @policy-table
import { evalNetworkWasm } from '@zterm/shared';

interface WasmRelayChip<TTable, THotInput, TOutput> {
  run(table: TTable, input: THotInput): TOutput;
}
import { createReadStream, existsSync, statSync } from 'fs';
import type { IncomingMessage, ServerResponse } from 'http';
import { serveJson } from './server-helpers';

// ---------------------------------------------------------------------------
// 1. Relay HTTP Route Auth Gate (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type RelayHttpAuthMode = 'public' | 'token-or-query' | 'bearer-strict';

export type RelayHttpAuthGateAction =
  | 'respond-options-204'
  | 'respond-not-found-404'
  | 'dispatch-public'
  | 'authenticate-token-or-query'
  | 'authenticate-bearer-and-validate-body'
  | 'authenticate-bearer-only';

export type RelayHttpAuthGateRow = {
  readonly isOptionsPreflight: boolean;
  readonly hasMatchedRoute: boolean | undefined;
  readonly authMode: RelayHttpAuthMode | undefined;
  readonly requiresBodySchema: boolean | undefined;
  readonly action: RelayHttpAuthGateAction;
};


export interface RelayHttpAuthGateInput {
  readonly method: string;
  readonly matchedAuthMode: RelayHttpAuthMode | null;
  readonly hasBodySchema: boolean;
}

export const RELAY_HTTP_AUTH_GATE_CHIPS: WasmRelayChip<typeof RELAY_HTTP_AUTH_GATE_TABLE, RelayHttpAuthGateInput, RelayHttpAuthGateAction> = {
  run(table, input) {
    return evalNetworkWasm<{ table: typeof RELAY_HTTP_AUTH_GATE_TABLE; input: RelayHttpAuthGateInput }, RelayHttpAuthGateAction>(
      'android_relay_http_auth_gate',
      { table, input },
    );
  },
};

// ---------------------------------------------------------------------------
// 2. Relay Host WebSocket Registration Admission (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type RelayHostRegistrationAction =
  | 'reject-unauthorized-host'
  | 'replace-existing-host-and-register'
  | 'register-fresh-host';

export type RelayHostRegistrationRow = {
  readonly validRegistration: boolean;
  readonly hasExistingHost: boolean | undefined;
  readonly action: RelayHostRegistrationAction;
};


export interface RelayHostRegistrationChipInput {
  readonly isAuthenticated: boolean;
  readonly hostId: string;
  readonly deviceId: string;
  readonly hasExistingHost: boolean;
}

export const RELAY_HOST_REGISTRATION_ADMIT_CHIPS: WasmRelayChip<typeof RELAY_HOST_REGISTRATION_TABLE, RelayHostRegistrationChipInput, RelayHostRegistrationAction> = {
  run(table, input) {
    return evalNetworkWasm<{ table: typeof RELAY_HOST_REGISTRATION_TABLE; input: RelayHostRegistrationChipInput }, RelayHostRegistrationAction>(
      'android_relay_host_registration',
      { table, input },
    );
  },
};

// ---------------------------------------------------------------------------
// 3. Relay Client Peer Lease Admission (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type RelayClientPeerAdmitAction =
  | 'reject-unauthorized-client'
  | 'reject-missing-host-id'
  | 'reject-missing-device-id'
  | 'reject-host-offline'
  | 'rebind-active-lease'
  | 'resume-idle-lease'
  | 'allocate-new-peer';

export type RelayClientPeerAdmitRow = {
  readonly isAuthenticated: boolean;
  readonly hasHostId: boolean | undefined;
  readonly hasDeviceId: boolean | undefined;
  readonly isTargetHostOnline: boolean | undefined;
  readonly hasActiveLeasePeer: boolean | undefined;
  readonly hasResumableIdlePeer: boolean | undefined;
  readonly action: RelayClientPeerAdmitAction;
  readonly rejectCloseCode: 4001 | 4000 | 4404 | null;
};


export interface RelayClientPeerAdmitInput {
  readonly isAuthenticated: boolean;
  readonly hostId: string;
  readonly deviceId: string;
  readonly isTargetHostOnline: boolean;
  readonly hasActiveLeasePeer: boolean;
  readonly hasResumableIdlePeer: boolean;
}

export interface RelayClientPeerAdmitOutput {
  readonly action: RelayClientPeerAdmitAction;
  readonly rejectCloseCode: 4001 | 4000 | 4404 | null;
  readonly rejectErrorMessage: string | null;
  readonly rejectCloseReason: string | null;
}

export const RELAY_CLIENT_PEER_ADMIT_CHIPS: WasmRelayChip<typeof RELAY_CLIENT_PEER_ADMIT_TABLE, RelayClientPeerAdmitInput, RelayClientPeerAdmitOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: typeof RELAY_CLIENT_PEER_ADMIT_TABLE; input: RelayClientPeerAdmitInput }, RelayClientPeerAdmitOutput>(
      'android_relay_client_peer_admit',
      { table, input },
    );
  },
};

// ---------------------------------------------------------------------------
// 4. Relay Host Envelope Route (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type RelayHostEnvelopeRouteAction =
  | 'drop-stale-host'
  | 'apply-directory-update'
  | 'drop-missing-peer'
  | 'close-target-peer'
  | 'forward-signal-to-open-peer'
  | 'drop-unhandled-envelope';

export type RelayHostEnvelopeRouteRow = {
  readonly isCurrentHostSocket: boolean;
  readonly isDirectoryUpdate: boolean | undefined;
  readonly hasTargetPeerClient: boolean | undefined;
  readonly isPeerClose: boolean | undefined;
  readonly isForwardableOpenSignal: boolean | undefined;
  readonly action: RelayHostEnvelopeRouteAction;
};


export interface RelayHostEnvelopeRouteInput {
  readonly isCurrentHostSocket: boolean;
  readonly envelopeType: string;
  readonly hasPeerId: boolean;
  readonly hasTargetPeerClient: boolean;
  readonly isTargetPeerSocketOpen: boolean;
  readonly hasSignalMessage: boolean;
}

export const RELAY_HOST_ENVELOPE_ROUTE_CHIPS: WasmRelayChip<typeof RELAY_HOST_ENVELOPE_ROUTE_TABLE, RelayHostEnvelopeRouteInput, RelayHostEnvelopeRouteAction> = {
  run(table, input) {
    return evalNetworkWasm<{ table: typeof RELAY_HOST_ENVELOPE_ROUTE_TABLE; input: RelayHostEnvelopeRouteInput }, RelayHostEnvelopeRouteAction>(
      'android_relay_host_envelope_route',
      { table, input },
    );
  },
};

// ---------------------------------------------------------------------------
// Wave 3 Ontology declarations (new server policy objects only)
// ---------------------------------------------------------------------------



// ---------------------------------------------------------------------------
// 5. Update Static Asset Serve Policy (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type RelayUpdateStaticServeAction =
  | 'respond-not-found-404'
  | 'respond-range-not-satisfiable-416'
  | 'serve-partial-206'
  | 'serve-full-200';

export type RelayUpdateStaticServeRow = {
  readonly fileExists: boolean;
  readonly hasApplicableRange: boolean | undefined;
  readonly rangeValid: boolean | undefined;
  readonly action: RelayUpdateStaticServeAction;
  readonly statusCode: 404 | 416 | 206 | 200;
};


export interface RelayUpdateStaticServeInput {
  readonly method: string | undefined;
  readonly fileExists: boolean;
  readonly totalSize: number;
  readonly rangeHeader: string;
}

export interface RelayUpdateStaticServeOutput {
  readonly action: RelayUpdateStaticServeAction;
  readonly statusCode: 404 | 416 | 206 | 200;
  readonly omitBody: boolean;
  readonly rangeStart: number;
  readonly rangeEnd: number;
}


export const RELAY_UPDATE_STATIC_SERVE_CHIPS: WasmRelayChip<typeof RELAY_UPDATE_STATIC_SERVE_TABLE, RelayUpdateStaticServeInput, RelayUpdateStaticServeOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: typeof RELAY_UPDATE_STATIC_SERVE_TABLE; input: RelayUpdateStaticServeInput }, RelayUpdateStaticServeOutput>(
      'android_relay_update_static_serve',
      { table, input },
    );
  },
};

// ---------------------------------------------------------------------------
// 6. Device Stream Frame Policy (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type RelayDeviceStreamFrameType =
  | 'devices-request'
  | 'device-meta'
  | 'control-ping'
  | 'client-debug-log'
  | 'client-debug-snapshot';

export type RelayDeviceStreamFrameAction =
  | 'update-presence-and-broadcast'
  | 'send-snapshots-only'
  | 'reject-missing-device-id'
  | 'accept-device-meta'
  | 'reply-control-pong'
  | 'reject-device-mismatch'
  | 'append-debug-logs'
  | 'set-debug-snapshot';

export type RelayDeviceStreamFrameErrorKind =
  | 'missing-device-id'
  | 'device-id-mismatch'
  | null;

export type RelayDeviceStreamFramePolicyRow = {
  readonly frameType: RelayDeviceStreamFrameType;
  readonly hasEffectiveDeviceId: boolean | undefined;
  readonly payloadMatchesConnection: boolean | undefined;
  readonly action: RelayDeviceStreamFrameAction;
  readonly errorKind: RelayDeviceStreamFrameErrorKind;
};


export interface RelayDeviceStreamFrameInput {
  readonly frameType: RelayDeviceStreamFrameType;
  readonly connectionDeviceId: string;
  readonly payloadDeviceId: string;
}

export interface RelayDeviceStreamFrameOutput {
  readonly action: RelayDeviceStreamFrameAction;
  readonly errorKind: RelayDeviceStreamFrameErrorKind;
  readonly effectiveDeviceId: string;
  readonly shouldBindConnectionDeviceId: boolean;
}


export const RELAY_DEVICE_STREAM_FRAME_POLICY_CHIPS: WasmRelayChip<typeof RELAY_DEVICE_STREAM_FRAME_POLICY_TABLE, RelayDeviceStreamFrameInput, RelayDeviceStreamFrameOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: typeof RELAY_DEVICE_STREAM_FRAME_POLICY_TABLE; input: RelayDeviceStreamFrameInput }, RelayDeviceStreamFrameOutput>(
      'android_relay_device_stream_frame',
      { table, input },
    );
  },
};

// ---------------------------------------------------------------------------
// 7. Client Peer Signal Forward Policy (@table:decisions + CompositeChip)
// ---------------------------------------------------------------------------

export type RelayClientSignalForwardAction =
  | 'forward-and-close-peer'
  | 'forward-only'
  | 'close-peer-without-forward'
  | 'drop-host-not-open';

export type RelayClientSignalForwardRow = {
  readonly isCloseSignal: boolean;
  readonly isHostSocketOpen: boolean;
  readonly action: RelayClientSignalForwardAction;
  readonly forwardToHost: boolean;
  readonly closePeerAfterForward: boolean;
};


export interface RelayClientSignalForwardInput {
  readonly messageType: string;
  readonly isHostSocketOpen: boolean;
}

export interface RelayClientSignalForwardOutput {
  readonly action: RelayClientSignalForwardAction;
  readonly forwardToHost: boolean;
  readonly closePeerAfterForward: boolean;
}

export const RELAY_CLIENT_SIGNAL_FORWARD_CHIPS: WasmRelayChip<typeof RELAY_CLIENT_SIGNAL_FORWARD_TABLE, RelayClientSignalForwardInput, RelayClientSignalForwardOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: typeof RELAY_CLIENT_SIGNAL_FORWARD_TABLE; input: RelayClientSignalForwardInput }, RelayClientSignalForwardOutput>(
      'android_relay_client_signal_forward',
      { table, input },
    );
  },
};

// ---------------------------------------------------------------------------
// Static Update File Streaming Helper
// ---------------------------------------------------------------------------

function writeStaticUpdateResponse(
  response: ServerResponse,
  filePath: string,
  totalSize: number,
  plan: ReturnType<typeof RELAY_UPDATE_STATIC_SERVE_CHIPS.run>,
): void {
  response.setHeader(
    'Content-Type',
    filePath.endsWith('.apk') ? 'application/vnd.android.package-archive' : 'application/octet-stream',
  );
  response.setHeader('Accept-Ranges', 'bytes');
  const isRange416 = plan.action === 'respond-range-not-satisfiable-416';
  const isPartial206 = plan.action === 'serve-partial-206';
  response.statusCode = plan.statusCode;
  void (isRange416 && response.setHeader('Content-Range', `bytes */${totalSize}`));
  void (isPartial206 && response.setHeader('Content-Range', `bytes ${plan.rangeStart}-${plan.rangeEnd}/${totalSize}`));
  void (isPartial206 && response.setHeader('Content-Length', plan.rangeEnd - plan.rangeStart + 1));
  void (!isRange416 && !isPartial206 && response.setHeader('Content-Length', totalSize));
  const shouldEndWithoutBody = isRange416 || plan.omitBody;
  void (shouldEndWithoutBody && response.end());
  void (!shouldEndWithoutBody && isPartial206 && createReadStream(filePath, { start: plan.rangeStart, end: plan.rangeEnd }).pipe(response));
  void (!shouldEndWithoutBody && !isPartial206 && createReadStream(filePath).pipe(response));
}

export function serveRelayUpdateStaticFile(options: {
  request: IncomingMessage;
  response: ServerResponse;
  filePath: string | null;
}): void {
  const { request, response, filePath } = options;
  const fileExists = Boolean(filePath && existsSync(filePath));
  const totalSize = fileExists && filePath ? statSync(filePath).size : 0;
  const rangeHeader = typeof request.headers.range === 'string' ? request.headers.range : '';
  const plan = RELAY_UPDATE_STATIC_SERVE_CHIPS.run(RELAY_UPDATE_STATIC_SERVE_TABLE, {
    method: request.method,
    fileExists,
    totalSize,
    rangeHeader,
  });

  const canServeFile = Boolean(filePath && plan.action !== 'respond-not-found-404');
  void (canServeFile
    ? writeStaticUpdateResponse(response, filePath!, totalSize, plan)
    : serveJson(response, { ok: false, message: 'update file not found' }, 404, {
      omitBody: plan.omitBody,
    }));
}

export { RELAY_HTTP_AUTH_GATE_TABLE, RELAY_HOST_REGISTRATION_TABLE, RELAY_CLIENT_PEER_ADMIT_TABLE, RELAY_HOST_ENVELOPE_ROUTE_TABLE, RELAY_SERVER_WAVE3_OBJECTS, RELAY_SERVER_WAVE3_RELATIONS, RELAY_UPDATE_STATIC_SERVE_TABLE, RELAY_DEVICE_STREAM_FRAME_POLICY_TABLE, RELAY_CLIENT_SIGNAL_FORWARD_TABLE };
