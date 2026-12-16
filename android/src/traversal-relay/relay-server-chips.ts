import {
  bindTypedChips,
  chip,
  decideRow,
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
      (table, facts) => decideRow(table, (row) => (
        row.isOptionsPreflight === facts.isOptionsPreflight
        && (row.hasMatchedRoute === undefined || row.hasMatchedRoute === facts.hasMatchedRoute)
        && (row.authMode === undefined || row.authMode === facts.authMode)
        && (
          row.requiresBodySchema === undefined
          || row.requiresBodySchema === facts.requiresBodySchema
        )
      )).action,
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
      (table, facts) => decideRow(table, (row) => (
        row.validRegistration === facts.validRegistration
        && (row.hasExistingHost === undefined || row.hasExistingHost === facts.hasExistingHost)
      )).action,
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
        const row = decideRow(table, (candidate) => (
          candidate.isAuthenticated === facts.isAuthenticated
          && (candidate.hasHostId === undefined || candidate.hasHostId === facts.hasHostId)
          && (candidate.hasDeviceId === undefined || candidate.hasDeviceId === facts.hasDeviceId)
          && (
            candidate.isTargetHostOnline === undefined
            || candidate.isTargetHostOnline === facts.isTargetHostOnline
          )
          && (
            candidate.hasActiveLeasePeer === undefined
            || candidate.hasActiveLeasePeer === facts.hasActiveLeasePeer
          )
          && (
            candidate.hasResumableIdlePeer === undefined
            || candidate.hasResumableIdlePeer === facts.hasResumableIdlePeer
          )
        ));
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
      (table, facts) => decideRow(table, (row) => (
        row.isCurrentHostSocket === facts.isCurrentHostSocket
        && (row.isDirectoryUpdate === undefined || row.isDirectoryUpdate === facts.isDirectoryUpdate)
        && (
          row.hasTargetPeerClient === undefined
          || row.hasTargetPeerClient === facts.hasTargetPeerClient
        )
        && (row.isPeerClose === undefined || row.isPeerClose === facts.isPeerClose)
        && (
          row.isForwardableOpenSignal === undefined
          || row.isForwardableOpenSignal === facts.isForwardableOpenSignal
        )
      )).action,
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
  if (!filePath || !existsSync(filePath)) {
    serveJson(response, { ok: false, message: 'update file not found' }, 404, {
      omitBody: request.method === 'HEAD',
    });
    return;
  }
  const totalSize = statSync(filePath).size;
  response.setHeader(
    'Content-Type',
    filePath.endsWith('.apk') ? 'application/vnd.android.package-archive' : 'application/octet-stream',
  );
  response.setHeader('Accept-Ranges', 'bytes');
  const rangeHeader = typeof request.headers.range === 'string' ? request.headers.range.trim() : '';
  const rangeMatch = rangeHeader ? /^bytes=(\d+)-(\d*)$/.exec(rangeHeader) : null;
  if (rangeMatch && totalSize > 0) {
    const start = Number(rangeMatch[1]);
    const end = Math.min(rangeMatch[2] ? Number(rangeMatch[2]) : totalSize - 1, totalSize - 1);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= totalSize) {
      response.statusCode = 416;
      response.setHeader('Content-Range', `bytes */${totalSize}`);
      response.end();
      return;
    }
    response.statusCode = 206;
    response.setHeader('Content-Range', `bytes ${start}-${end}/${totalSize}`);
    response.setHeader('Content-Length', end - start + 1);
    if (request.method === 'HEAD') {
      response.end();
      return;
    }
    createReadStream(filePath, { start, end }).pipe(response);
    return;
  }
  response.statusCode = 200;
  response.setHeader('Content-Length', totalSize);
  if (request.method === 'HEAD') {
    response.end();
    return;
  }
  createReadStream(filePath).pipe(response);
}
