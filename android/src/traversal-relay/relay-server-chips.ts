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

// @table:decisions module=relay_server_chips object=RelayHttpRouteAdmission
export const RELAY_HTTP_AUTH_GATE_TABLE: readonly RelayHttpAuthGateRow[] = Object.freeze([
  {
    isOptionsPreflight: true,
    hasMatchedRoute: undefined,
    authMode: undefined,
    requiresBodySchema: undefined,
    action: 'respond-options-204',
  },
  {
    isOptionsPreflight: false,
    hasMatchedRoute: false,
    authMode: undefined,
    requiresBodySchema: undefined,
    action: 'respond-not-found-404',
  },
  {
    isOptionsPreflight: false,
    hasMatchedRoute: true,
    authMode: 'public',
    requiresBodySchema: undefined,
    action: 'dispatch-public',
  },
  {
    isOptionsPreflight: false,
    hasMatchedRoute: true,
    authMode: 'token-or-query',
    requiresBodySchema: undefined,
    action: 'authenticate-token-or-query',
  },
  {
    isOptionsPreflight: false,
    hasMatchedRoute: true,
    authMode: 'bearer-strict',
    requiresBodySchema: true,
    action: 'authenticate-bearer-and-validate-body',
  },
  {
    isOptionsPreflight: false,
    hasMatchedRoute: true,
    authMode: 'bearer-strict',
    requiresBodySchema: false,
    action: 'authenticate-bearer-only',
  },]);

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

// @table:decisions module=relay_server_chips object=RelayHostRegistrationAdmission
export const RELAY_HOST_REGISTRATION_TABLE: readonly RelayHostRegistrationRow[] = Object.freeze([
  {
    validRegistration: false,
    hasExistingHost: undefined,
    action: 'reject-unauthorized-host',
  },
  {
    validRegistration: true,
    hasExistingHost: true,
    action: 'replace-existing-host-and-register',
  },
  {
    validRegistration: true,
    hasExistingHost: false,
    action: 'register-fresh-host',
  },]);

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

// @table:decisions module=relay_server_chips object=RelayClientPeerLeaseResolution
export const RELAY_CLIENT_PEER_ADMIT_TABLE: readonly RelayClientPeerAdmitRow[] = Object.freeze([
  {
    isAuthenticated: false,
    hasHostId: undefined,
    hasDeviceId: undefined,
    isTargetHostOnline: undefined,
    hasActiveLeasePeer: undefined,
    hasResumableIdlePeer: undefined,
    action: 'reject-unauthorized-client',
    rejectCloseCode: 4001,
  },
  {
    isAuthenticated: true,
    hasHostId: false,
    hasDeviceId: undefined,
    isTargetHostOnline: undefined,
    hasActiveLeasePeer: undefined,
    hasResumableIdlePeer: undefined,
    action: 'reject-missing-host-id',
    rejectCloseCode: 4000,
  },
  {
    isAuthenticated: true,
    hasHostId: true,
    hasDeviceId: false,
    isTargetHostOnline: undefined,
    hasActiveLeasePeer: undefined,
    hasResumableIdlePeer: undefined,
    action: 'reject-missing-device-id',
    rejectCloseCode: 4000,
  },
  {
    isAuthenticated: true,
    hasHostId: true,
    hasDeviceId: true,
    isTargetHostOnline: false,
    hasActiveLeasePeer: undefined,
    hasResumableIdlePeer: undefined,
    action: 'reject-host-offline',
    rejectCloseCode: 4404,
  },
  {
    isAuthenticated: true,
    hasHostId: true,
    hasDeviceId: true,
    isTargetHostOnline: true,
    hasActiveLeasePeer: true,
    hasResumableIdlePeer: undefined,
    action: 'rebind-active-lease',
    rejectCloseCode: null,
  },
  {
    isAuthenticated: true,
    hasHostId: true,
    hasDeviceId: true,
    isTargetHostOnline: true,
    hasActiveLeasePeer: false,
    hasResumableIdlePeer: true,
    action: 'resume-idle-lease',
    rejectCloseCode: null,
  },
  {
    isAuthenticated: true,
    hasHostId: true,
    hasDeviceId: true,
    isTargetHostOnline: true,
    hasActiveLeasePeer: false,
    hasResumableIdlePeer: false,
    action: 'allocate-new-peer',
    rejectCloseCode: null,
  },]);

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

// @table:decisions module=relay_server_chips object=RelayHostEnvelopeRoute
export const RELAY_HOST_ENVELOPE_ROUTE_TABLE: readonly RelayHostEnvelopeRouteRow[] = Object.freeze([
  {
    isCurrentHostSocket: false,
    isDirectoryUpdate: undefined,
    hasTargetPeerClient: undefined,
    isPeerClose: undefined,
    isForwardableOpenSignal: undefined,
    action: 'drop-stale-host',
  },
  {
    isCurrentHostSocket: true,
    isDirectoryUpdate: true,
    hasTargetPeerClient: undefined,
    isPeerClose: undefined,
    isForwardableOpenSignal: undefined,
    action: 'apply-directory-update',
  },
  {
    isCurrentHostSocket: true,
    isDirectoryUpdate: false,
    hasTargetPeerClient: false,
    isPeerClose: undefined,
    isForwardableOpenSignal: undefined,
    action: 'drop-missing-peer',
  },
  {
    isCurrentHostSocket: true,
    isDirectoryUpdate: false,
    hasTargetPeerClient: true,
    isPeerClose: true,
    isForwardableOpenSignal: undefined,
    action: 'close-target-peer',
  },
  {
    isCurrentHostSocket: true,
    isDirectoryUpdate: false,
    hasTargetPeerClient: true,
    isPeerClose: false,
    isForwardableOpenSignal: true,
    action: 'forward-signal-to-open-peer',
  },
  {
    isCurrentHostSocket: true,
    isDirectoryUpdate: false,
    hasTargetPeerClient: true,
    isPeerClose: false,
    isForwardableOpenSignal: false,
    action: 'drop-unhandled-envelope',
  },]);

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

// @table:objects module=relay_server_chips
export const RELAY_SERVER_WAVE3_OBJECTS = Object.freeze([
  { object: 'TraversalRelayService', idField: 'relayId', authorityStore: 'TraversalRelayServer', derivedViews: 'TraversalRelayStatus', owner: 'traversal_relay', stateful: true },
  { object: 'RelayUpdateStaticServePolicy', idField: 'requestId', authorityStore: 'relay-server-chips', derivedViews: 'TraversalRelayServer', owner: 'relay_server_chips', stateful: false },
  { object: 'RelayDeviceStreamFramePolicy', idField: 'connectionId', authorityStore: 'relay-server-chips', derivedViews: 'TraversalRelayServer', owner: 'relay_server_chips', stateful: false },
  { object: 'RelayClientSignalForwardPolicy', idField: 'peerId', authorityStore: 'relay-server-chips', derivedViews: 'TraversalRelayServer', owner: 'relay_server_chips', stateful: false },
]);

// @table:relations module=relay_server_chips
export const RELAY_SERVER_WAVE3_RELATIONS = Object.freeze([
  { from: 'TraversalRelayService', relation: 'serves_update_static_via', to: 'RelayUpdateStaticServePolicy', cardinality: '0..32', direction: 'downward' },
  { from: 'TraversalRelayService', relation: 'governs_device_stream_frame_via', to: 'RelayDeviceStreamFramePolicy', cardinality: '0..64', direction: 'downward' },
  { from: 'TraversalRelayService', relation: 'forwards_client_signal_via', to: 'RelayClientSignalForwardPolicy', cardinality: '0..64', direction: 'downward' },
]);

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

// @table:decisions module=relay_server_chips object=RelayUpdateStaticServePolicy
export const RELAY_UPDATE_STATIC_SERVE_TABLE: readonly RelayUpdateStaticServeRow[] = Object.freeze([
  { fileExists: false, hasApplicableRange: undefined, rangeValid: undefined, action: 'respond-not-found-404', statusCode: 404 },
  { fileExists: true, hasApplicableRange: true, rangeValid: false, action: 'respond-range-not-satisfiable-416', statusCode: 416 },
  { fileExists: true, hasApplicableRange: true, rangeValid: true, action: 'serve-partial-206', statusCode: 206 },
  { fileExists: true, hasApplicableRange: false, rangeValid: undefined, action: 'serve-full-200', statusCode: 200 },
]);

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

// @table:decisions module=relay_server_chips object=RelayDeviceStreamFramePolicy
export const RELAY_DEVICE_STREAM_FRAME_POLICY_TABLE: readonly RelayDeviceStreamFramePolicyRow[] = Object.freeze([
  { frameType: 'devices-request', hasEffectiveDeviceId: true, payloadMatchesConnection: undefined, action: 'update-presence-and-broadcast', errorKind: null },
  { frameType: 'devices-request', hasEffectiveDeviceId: false, payloadMatchesConnection: undefined, action: 'send-snapshots-only', errorKind: null },
  { frameType: 'device-meta', hasEffectiveDeviceId: false, payloadMatchesConnection: undefined, action: 'reject-missing-device-id', errorKind: 'missing-device-id' },
  { frameType: 'device-meta', hasEffectiveDeviceId: true, payloadMatchesConnection: undefined, action: 'accept-device-meta', errorKind: null },
  { frameType: 'control-ping', hasEffectiveDeviceId: undefined, payloadMatchesConnection: undefined, action: 'reply-control-pong', errorKind: null },
  { frameType: 'client-debug-log', hasEffectiveDeviceId: false, payloadMatchesConnection: undefined, action: 'reject-missing-device-id', errorKind: 'missing-device-id' },
  { frameType: 'client-debug-log', hasEffectiveDeviceId: true, payloadMatchesConnection: false, action: 'reject-device-mismatch', errorKind: 'device-id-mismatch' },
  { frameType: 'client-debug-log', hasEffectiveDeviceId: true, payloadMatchesConnection: true, action: 'append-debug-logs', errorKind: null },
  { frameType: 'client-debug-snapshot', hasEffectiveDeviceId: false, payloadMatchesConnection: undefined, action: 'reject-missing-device-id', errorKind: 'missing-device-id' },
  { frameType: 'client-debug-snapshot', hasEffectiveDeviceId: true, payloadMatchesConnection: false, action: 'reject-device-mismatch', errorKind: 'device-id-mismatch' },
  { frameType: 'client-debug-snapshot', hasEffectiveDeviceId: true, payloadMatchesConnection: true, action: 'set-debug-snapshot', errorKind: null },
]);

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

// @table:decisions module=relay_server_chips object=RelayClientSignalForwardPolicy
export const RELAY_CLIENT_SIGNAL_FORWARD_TABLE: readonly RelayClientSignalForwardRow[] = Object.freeze([
  { isCloseSignal: true, isHostSocketOpen: true, action: 'forward-and-close-peer', forwardToHost: true, closePeerAfterForward: true },
  { isCloseSignal: true, isHostSocketOpen: false, action: 'close-peer-without-forward', forwardToHost: false, closePeerAfterForward: true },
  { isCloseSignal: false, isHostSocketOpen: true, action: 'forward-only', forwardToHost: true, closePeerAfterForward: false },
  { isCloseSignal: false, isHostSocketOpen: false, action: 'drop-host-not-open', forwardToHost: false, closePeerAfterForward: false },
]);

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

  filePath && plan.action !== 'respond-not-found-404' ? (() => {
    response.setHeader(
      'Content-Type',
      filePath.endsWith('.apk') ? 'application/vnd.android.package-archive' : 'application/octet-stream',
    );
    response.setHeader('Accept-Ranges', 'bytes');

    plan.action === 'respond-range-not-satisfiable-416'
      ? (() => {
          response.statusCode = plan.statusCode;
          response.setHeader('Content-Range', `bytes */${totalSize}`);
          response.end();
        })()
      : plan.action === 'serve-partial-206'
        ? (() => {
            response.statusCode = plan.statusCode;
            response.setHeader('Content-Range', `bytes ${plan.rangeStart}-${plan.rangeEnd}/${totalSize}`);
            response.setHeader('Content-Length', plan.rangeEnd - plan.rangeStart + 1);
            plan.omitBody
              ? response.end()
              : createReadStream(filePath, { start: plan.rangeStart, end: plan.rangeEnd }).pipe(response);
          })()
        : (() => {
            response.statusCode = plan.statusCode;
            response.setHeader('Content-Length', totalSize);
            plan.omitBody ? response.end() : createReadStream(filePath).pipe(response);
          })();
  })() : (() => {
    serveJson(response, { ok: false, message: 'update file not found' }, 404, {
      omitBody: plan.omitBody,
    });
  })();
}
