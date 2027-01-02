/**
 * traversal-relay server 纯 helper 子模块（relay.account_directory）。
 * 从 server.ts 拆出：字符串/HTTP/JSON/socket envelope/key 等无状态纯函数。
 */
import { sendWireJsonFrame } from '@zterm/shared/protocol';
import type { IncomingMessage, ServerResponse } from 'http';
import { WebSocket } from 'ws';

interface SignalMessage {
  type: 'rtc-init' | 'rtc-offer' | 'rtc-answer' | 'rtc-candidate' | 'rtc-close' | 'rtc-error';
  payload?: Record<string, unknown>;
}

interface RelayHostEnvelope {
  type:
    | 'relay-ready'
    | 'relay-signal'
    | 'relay-peer-close'
    | 'relay-error'
    | 'directory-update'
    | 'global-network-policy-update'
    | 'client-telemetry-events';
  peerId?: string;
  message?: SignalMessage;
  reason?: string;
  hostId?: string;
  payload?: Record<string, unknown>;
  directory?: {
    endpoints?: RelayEndpointCandidate[];
    sessions?: RelayTmuxSessionSnapshot[];
    publishedAt?: string;
  };
}

interface DevicePresenceOutputEnvelope {
  type: 'devices-snapshot' | 'device-updated' | 'directory-snapshot' | 'control-pong' | 'relay-error' | 'client-debug-request' | 'global-network-policy-update' | 'app-topic-push';
  payload?: Record<string, unknown>;
  reason?: string;
}

import type { RelayEndpointCandidate, RelayTmuxSessionSnapshot } from '@zterm/shared/relay-directory';

export function asString(value: unknown) {
  return typeof value === 'string' ? value.trim() : '';
}

export function writeCorsHeaders(response: ServerResponse) {
  response.setHeader('Access-Control-Allow-Origin', '*');
  response.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  response.setHeader('Access-Control-Allow-Methods', 'GET,HEAD,POST,PUT,PATCH,DELETE,OPTIONS');
}

export function serveJson(
  response: ServerResponse,
  payload: unknown,
  statusCode = 200,
  options: { omitBody?: boolean } = {},
) {
  response.statusCode = statusCode;
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.end(options.omitBody ? undefined : JSON.stringify(payload));
}

export function serveHtml(response: ServerResponse, html: string, statusCode = 200) {
  response.statusCode = statusCode;
  response.setHeader('Content-Type', 'text/html; charset=utf-8');
  response.end(html);
}

export async function readJsonBody<T>(request: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  const raw = Buffer.concat(chunks).toString('utf-8');
  return raw.trim() ? JSON.parse(raw) as T : {} as T;
}

export function extractAccessToken(request: IncomingMessage, url: URL) {
const authHeader = asString(request.headers.authorization);
return (authHeader.toLowerCase().startsWith('bearer ')) ? (authHeader.slice(7).trim()) : (asString(url.searchParams.get('token') || url.searchParams.get('accessToken')));
}

export function sendHostEnvelope(socket: WebSocket, envelope: RelayHostEnvelope) {
if ((socket.readyState !== WebSocket.OPEN)) return undefined;
sendWireJsonFrame(socket, envelope);
return undefined;
}

export function sendDeviceEnvelope(socket: WebSocket, envelope: DevicePresenceOutputEnvelope) {
if ((socket.readyState !== WebSocket.OPEN)) return undefined;
sendWireJsonFrame(socket, envelope);
return undefined;
}

export function hostKey(userId: string, hostId: string) {
  return `${userId}:${hostId}`;
}

export function deviceKey(userId: string, deviceId: string) {
  return `${userId}:${deviceId}`;
}

const ALLOWED_CLIENT_PEER_LANES = new Set<string>(['rtc-direct', 'rtc-relay']);

export type ClientPeerLane = 'rtc-direct' | 'rtc-relay' | '';

export function normalizeClientPeerLane(lane?: string): ClientPeerLane {
  const normalized = asString(lane).toLowerCase();
  return ALLOWED_CLIENT_PEER_LANES.has(normalized) ? (normalized as 'rtc-direct' | 'rtc-relay') : '';
}

export function clientPeerLeaseKey(userId: string, hostId: string, deviceId: string) {
const normalizedDeviceId = asString(deviceId);
return (!normalizedDeviceId) ? (null) : (`${userId}:${hostId}:${normalizedDeviceId}`);
}

export function clientPeerLaneLeaseKey(userId: string, hostId: string, deviceId: string, lane?: string) {
  const base = clientPeerLeaseKey(userId, hostId, deviceId);
  if (!base) return null;
  const normalizedLane = normalizeClientPeerLane(lane);
  return normalizedLane ? `${base}:${normalizedLane}` : base;
}
