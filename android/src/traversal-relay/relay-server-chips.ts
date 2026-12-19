import {
  bindTypedChips,
  chip,
  l0TableDecide,
  type CompositeChip,
} from '@zterm/shared';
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

export const RELAY_HTTP_AUTH_GATE_CHIPS: CompositeChip<
  typeof RELAY_HTTP_AUTH_GATE_TABLE,
  RelayHttpAuthGateInput,
  RelayHttpAuthGateAction
> = bindTypedChips(
  'relay.http_auth_gate.chips',
  'http_route_match_context',
  'http_auth_gate_action',
  [
    chip<
      typeof RELAY_HTTP_AUTH_GATE_TABLE,
      RelayHttpAuthGateInput,
      {
        readonly isOptionsPreflight: boolean;
        readonly hasMatchedRoute: boolean;
        readonly authMode: RelayHttpAuthMode | undefined;
        readonly requiresBodySchema: boolean;
      }
    >(
      'normalize_http_route_auth_context',
      'http_route_match_context',
      'normalized_http_auth_context',
      'Pure',
      (_ctx, input) => ({
        isOptionsPreflight: input.method === 'OPTIONS',
        hasMatchedRoute: input.matchedAuthMode !== null,
        authMode: input.matchedAuthMode ?? undefined,
        requiresBodySchema: input.hasBodySchema,
      }),
    ),
    chip<
      typeof RELAY_HTTP_AUTH_GATE_TABLE,
      {
        readonly isOptionsPreflight: boolean;
        readonly hasMatchedRoute: boolean;
        readonly authMode: RelayHttpAuthMode | undefined;
        readonly requiresBodySchema: boolean;
      },
      RelayHttpAuthGateAction
    >(
      'decide_http_auth_gate_action',
      'normalized_http_auth_context',
      'http_auth_gate_action',
      'Pure',
      (table, facts) => l0TableDecide(table, {
        isOptionsPreflight: facts.isOptionsPreflight,
        hasMatchedRoute: facts.hasMatchedRoute,
        authMode: facts.authMode,
        requiresBodySchema: facts.requiresBodySchema,
      }).action,
    ),
  ],
);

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

export const RELAY_HOST_REGISTRATION_ADMIT_CHIPS: CompositeChip<
  typeof RELAY_HOST_REGISTRATION_TABLE,
  RelayHostRegistrationChipInput,
  RelayHostRegistrationAction
> = bindTypedChips(
  'relay.host_registration_admit.chips',
  'host_ws_registration_request',
  'host_ws_registration_action',
  [
    chip<
      typeof RELAY_HOST_REGISTRATION_TABLE,
      RelayHostRegistrationChipInput,
      { readonly validRegistration: boolean; readonly hasExistingHost: boolean }
    >(
      'validate_host_registration_identity',
      'host_ws_registration_request',
      'validated_host_registration',
      'Pure',
      (_ctx, input) => ({
        validRegistration:
          input.isAuthenticated
          && input.hostId.trim().length > 0
          && input.deviceId.trim().length > 0,
        hasExistingHost: input.hasExistingHost,
      }),
    ),
    chip<
      typeof RELAY_HOST_REGISTRATION_TABLE,
      { readonly validRegistration: boolean; readonly hasExistingHost: boolean },
      RelayHostRegistrationAction
    >(
      'decide_host_registration_action',
      'validated_host_registration',
      'host_ws_registration_action',
      'Pure',
      (table, facts) => l0TableDecide(table, {
        validRegistration: facts.validRegistration,
        hasExistingHost: facts.hasExistingHost,
      }).action,
    ),
  ],
);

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

export const RELAY_CLIENT_PEER_ADMIT_CHIPS: CompositeChip<
  typeof RELAY_CLIENT_PEER_ADMIT_TABLE,
  RelayClientPeerAdmitInput,
  RelayClientPeerAdmitOutput
> = bindTypedChips(
  'relay.client_peer_admit.chips',
  'client_peer_ws_request',
  'client_peer_lease_decision',
  [
    chip<
      typeof RELAY_CLIENT_PEER_ADMIT_TABLE,
      RelayClientPeerAdmitInput,
      {
        readonly isAuthenticated: boolean;
        readonly trimmedHostId: string;
        readonly hasHostId: boolean;
        readonly hasDeviceId: boolean;
        readonly isTargetHostOnline: boolean;
        readonly hasActiveLeasePeer: boolean;
        readonly hasResumableIdlePeer: boolean;
      }
    >(
      'inspect_client_peer_credentials_and_lease',
      'client_peer_ws_request',
      'normalized_client_peer_facts',
      'Pure',
      (_ctx, input) => {
        const trimmedHostId = input.hostId.trim();
        return {
          isAuthenticated: input.isAuthenticated,
          trimmedHostId,
          hasHostId: trimmedHostId.length > 0,
          hasDeviceId: input.deviceId.trim().length > 0,
          isTargetHostOnline: input.isTargetHostOnline,
          hasActiveLeasePeer: input.hasActiveLeasePeer,
          hasResumableIdlePeer: input.hasResumableIdlePeer,
        };
      },
    ),
    chip<
      typeof RELAY_CLIENT_PEER_ADMIT_TABLE,
      {
        readonly isAuthenticated: boolean;
        readonly trimmedHostId: string;
        readonly hasHostId: boolean;
        readonly hasDeviceId: boolean;
        readonly isTargetHostOnline: boolean;
        readonly hasActiveLeasePeer: boolean;
        readonly hasResumableIdlePeer: boolean;
      },
      RelayClientPeerAdmitOutput
    >(
      'decide_client_peer_lease_admission',
      'normalized_client_peer_facts',
      'client_peer_lease_decision',
      'Pure',
      (table, facts) => {
        const row = l0TableDecide(table, {
          isAuthenticated: facts.isAuthenticated,
          hasHostId: facts.hasHostId,
          hasDeviceId: facts.hasDeviceId,
          isTargetHostOnline: facts.isTargetHostOnline,
          hasActiveLeasePeer: facts.hasActiveLeasePeer,
          hasResumableIdlePeer: facts.hasResumableIdlePeer,
        });
        const rejectErrorMessage =
          row.action === 'reject-unauthorized-client'
            ? 'unauthorized relay client'
            : row.action === 'reject-missing-host-id'
              ? 'hostId is required'
              : row.action === 'reject-missing-device-id'
                ? 'deviceId is required'
                : row.action === 'reject-host-offline'
                  ? `host ${facts.trimmedHostId} is offline`
                  : null;
        const rejectCloseReason =
          row.action === 'reject-host-offline' ? 'host offline' : rejectErrorMessage;
        return {
          action: row.action,
          rejectCloseCode: row.rejectCloseCode,
          rejectErrorMessage,
          rejectCloseReason,
        };
      },
    ),
  ],
);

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

export const RELAY_HOST_ENVELOPE_ROUTE_CHIPS: CompositeChip<
  typeof RELAY_HOST_ENVELOPE_ROUTE_TABLE,
  RelayHostEnvelopeRouteInput,
  RelayHostEnvelopeRouteAction
> = bindTypedChips(
  'relay.host_envelope_route.chips',
  'host_ws_envelope',
  'host_envelope_route_action',
  [
    chip<
      typeof RELAY_HOST_ENVELOPE_ROUTE_TABLE,
      RelayHostEnvelopeRouteInput,
      {
        readonly isCurrentHostSocket: boolean;
        readonly isDirectoryUpdate: boolean;
        readonly hasTargetPeerClient: boolean;
        readonly isPeerClose: boolean;
        readonly isForwardableOpenSignal: boolean;
      }
    >(
      'classify_host_ws_envelope',
      'host_ws_envelope',
      'classified_host_envelope',
      'Pure',
      (_ctx, input) => ({
        isCurrentHostSocket: input.isCurrentHostSocket,
        isDirectoryUpdate: input.envelopeType === 'directory-update',
        hasTargetPeerClient: input.hasPeerId && input.hasTargetPeerClient,
        isPeerClose: input.envelopeType === 'relay-peer-close',
        isForwardableOpenSignal:
          input.envelopeType === 'relay-signal'
          && input.hasSignalMessage
          && input.isTargetPeerSocketOpen,
      }),
    ),
    chip<
      typeof RELAY_HOST_ENVELOPE_ROUTE_TABLE,
      {
        readonly isCurrentHostSocket: boolean;
        readonly isDirectoryUpdate: boolean;
        readonly hasTargetPeerClient: boolean;
        readonly isPeerClose: boolean;
        readonly isForwardableOpenSignal: boolean;
      },
      RelayHostEnvelopeRouteAction
    >(
      'decide_host_envelope_route',
      'classified_host_envelope',
      'host_envelope_route_action',
      'Pure',
      (table, facts) => l0TableDecide(table, {
        isCurrentHostSocket: facts.isCurrentHostSocket,
        isDirectoryUpdate: facts.isDirectoryUpdate,
        hasTargetPeerClient: facts.hasTargetPeerClient,
        isPeerClose: facts.isPeerClose,
        isForwardableOpenSignal: facts.isForwardableOpenSignal,
      }).action,
    ),
  ],
);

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

interface NormalizedUpdateStaticFacts {
  readonly fileExists: boolean;
  readonly hasApplicableRange: boolean;
  readonly rangeValid: boolean;
  readonly omitBody: boolean;
  readonly rangeStart: number;
  readonly rangeEnd: number;
}

export const RELAY_UPDATE_STATIC_SERVE_CHIPS: CompositeChip<
  typeof RELAY_UPDATE_STATIC_SERVE_TABLE,
  RelayUpdateStaticServeInput,
  RelayUpdateStaticServeOutput
> = bindTypedChips(
  'relay.update_static_serve.chips',
  'update_static_request',
  'update_static_serve_plan',
  [
    chip<
      typeof RELAY_UPDATE_STATIC_SERVE_TABLE,
      RelayUpdateStaticServeInput,
      NormalizedUpdateStaticFacts
    >(
      'parse_update_static_range_request',
      'update_static_request',
      'normalized_update_static_facts',
      'Pure',
      (_ctx, input) => {
        const trimmedRange = input.rangeHeader.trim();
        const match = trimmedRange ? /^bytes=(\d+)-(\d*)$/.exec(trimmedRange) : null;
        const hasApplicableRange = Boolean(input.fileExists && match && input.totalSize > 0);
        if (!hasApplicableRange || !match) {
          return {
            fileExists: input.fileExists,
            hasApplicableRange: false,
            rangeValid: false,
            omitBody: input.method === 'HEAD',
            rangeStart: 0,
            rangeEnd: Math.max(0, input.totalSize - 1),
          };
        }
        const start = Number(match[1]);
        const end = Math.min(match[2] ? Number(match[2]) : input.totalSize - 1, input.totalSize - 1);
        const rangeValid = Number.isFinite(start) && Number.isFinite(end) && start >= 0 && start <= end && start < input.totalSize;
        return {
          fileExists: input.fileExists,
          hasApplicableRange: true,
          rangeValid,
          omitBody: input.method === 'HEAD',
          rangeStart: start,
          rangeEnd: end,
        };
      },
    ),
    chip<
      typeof RELAY_UPDATE_STATIC_SERVE_TABLE,
      NormalizedUpdateStaticFacts,
      RelayUpdateStaticServeOutput
    >(
      'decide_update_static_serve_plan',
      'normalized_update_static_facts',
      'update_static_serve_plan',
      'Pure',
      (table, facts) => {
        const row = l0TableDecide(table, {
          fileExists: facts.fileExists,
          hasApplicableRange: facts.hasApplicableRange,
          rangeValid: facts.rangeValid,
        });
        return {
          action: row.action,
          statusCode: row.statusCode,
          omitBody: facts.omitBody,
          rangeStart: facts.rangeStart,
          rangeEnd: facts.rangeEnd,
        };
      },
    ),
  ],
);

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

interface NormalizedDeviceStreamFrameFacts {
  readonly frameType: RelayDeviceStreamFrameType;
  readonly hasEffectiveDeviceId: boolean;
  readonly payloadMatchesConnection: boolean;
  readonly effectiveDeviceId: string;
  readonly shouldBindConnectionDeviceId: boolean;
}

export const RELAY_DEVICE_STREAM_FRAME_POLICY_CHIPS: CompositeChip<
  typeof RELAY_DEVICE_STREAM_FRAME_POLICY_TABLE,
  RelayDeviceStreamFrameInput,
  RelayDeviceStreamFrameOutput
> = bindTypedChips(
  'relay.device_stream_frame_policy.chips',
  'device_stream_frame_request',
  'device_stream_frame_decision',
  [
    chip<
      typeof RELAY_DEVICE_STREAM_FRAME_POLICY_TABLE,
      RelayDeviceStreamFrameInput,
      NormalizedDeviceStreamFrameFacts
    >(
      'inspect_device_stream_frame_identity',
      'device_stream_frame_request',
      'normalized_device_stream_frame_facts',
      'Pure',
      (_ctx, input) => {
        const connectionDeviceId = input.connectionDeviceId.trim();
        const payloadDeviceId = input.payloadDeviceId.trim();
        const effectiveDeviceId = input.frameType === 'device-meta'
          ? (payloadDeviceId || connectionDeviceId)
          : connectionDeviceId;
        const payloadMatchesConnection = !payloadDeviceId || payloadDeviceId === connectionDeviceId;
        return {
          frameType: input.frameType,
          hasEffectiveDeviceId: effectiveDeviceId.length > 0,
          payloadMatchesConnection,
          effectiveDeviceId,
          shouldBindConnectionDeviceId: input.frameType === 'device-meta' && connectionDeviceId.length === 0 && effectiveDeviceId.length > 0,
        };
      },
    ),
    chip<
      typeof RELAY_DEVICE_STREAM_FRAME_POLICY_TABLE,
      NormalizedDeviceStreamFrameFacts,
      RelayDeviceStreamFrameOutput
    >(
      'decide_device_stream_frame_action',
      'normalized_device_stream_frame_facts',
      'device_stream_frame_decision',
      'Pure',
      (table, facts) => {
        const row = l0TableDecide(table, {
          frameType: facts.frameType,
          hasEffectiveDeviceId: facts.hasEffectiveDeviceId,
          payloadMatchesConnection: facts.payloadMatchesConnection,
        });
        return {
          action: row.action,
          errorKind: row.errorKind,
          effectiveDeviceId: facts.effectiveDeviceId,
          shouldBindConnectionDeviceId: facts.shouldBindConnectionDeviceId,
        };
      },
    ),
  ],
);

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

export const RELAY_CLIENT_SIGNAL_FORWARD_CHIPS: CompositeChip<
  typeof RELAY_CLIENT_SIGNAL_FORWARD_TABLE,
  RelayClientSignalForwardInput,
  RelayClientSignalForwardOutput
> = bindTypedChips(
  'relay.client_signal_forward.chips',
  'client_signal_forward_request',
  'client_signal_forward_plan',
  [
    chip<
      typeof RELAY_CLIENT_SIGNAL_FORWARD_TABLE,
      RelayClientSignalForwardInput,
      { readonly isCloseSignal: boolean; readonly isHostSocketOpen: boolean }
    >(
      'classify_client_signal_forward',
      'client_signal_forward_request',
      'classified_client_signal_forward',
      'Pure',
      (_ctx, input) => ({
        isCloseSignal: input.messageType === 'rtc-close',
        isHostSocketOpen: input.isHostSocketOpen,
      }),
    ),
    chip<
      typeof RELAY_CLIENT_SIGNAL_FORWARD_TABLE,
      { readonly isCloseSignal: boolean; readonly isHostSocketOpen: boolean },
      RelayClientSignalForwardOutput
    >(
      'decide_client_signal_forward_plan',
      'classified_client_signal_forward',
      'client_signal_forward_plan',
      'Pure',
      (table, facts) => {
        const row = l0TableDecide(table, {
          isCloseSignal: facts.isCloseSignal,
          isHostSocketOpen: facts.isHostSocketOpen,
        });
        return {
          action: row.action,
          forwardToHost: row.forwardToHost,
          closePeerAfterForward: row.closePeerAfterForward,
        };
      },
    ),
  ],
);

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

  if (plan.action === 'respond-not-found-404' || !filePath) {
    serveJson(response, { ok: false, message: 'update file not found' }, 404, {
      omitBody: plan.omitBody,
    });
    return;
  }

  response.setHeader(
    'Content-Type',
    filePath.endsWith('.apk') ? 'application/vnd.android.package-archive' : 'application/octet-stream',
  );
  response.setHeader('Accept-Ranges', 'bytes');

  if (plan.action === 'respond-range-not-satisfiable-416') {
    response.statusCode = plan.statusCode;
    response.setHeader('Content-Range', `bytes */${totalSize}`);
    response.end();
    return;
  }

  if (plan.action === 'serve-partial-206') {
    response.statusCode = plan.statusCode;
    response.setHeader('Content-Range', `bytes ${plan.rangeStart}-${plan.rangeEnd}/${totalSize}`);
    response.setHeader('Content-Length', plan.rangeEnd - plan.rangeStart + 1);
    if (plan.omitBody) {
      response.end();
      return;
    }
    createReadStream(filePath, { start: plan.rangeStart, end: plan.rangeEnd }).pipe(response);
    return;
  }

  response.statusCode = plan.statusCode;
  response.setHeader('Content-Length', totalSize);
  if (plan.omitBody) {
    response.end();
    return;
  }
  createReadStream(filePath).pipe(response);
}
