import type { IncomingMessage, ServerResponse } from 'http';
import { homedir } from 'os';
import { dirname, join, resolve } from 'path';
import {
  CLI_SLOT_CONFIG_SCHEMA_VERSION,
  SlotConfigValidationError,
  type CloudSlotState,
  type SyncedSlotBinding,
} from '@zterm/shared/connection/cli-slot-config';
import {
  DeviceCleanupRejectedError,
  MachineIdentityError,
  type TraversalRelayPublicUser,
} from './store';
import {
  DeviceQuotaExceededError,
  RelayDeviceMergeError,
  RelayDeviceNotFoundError,
} from './sqlite-store';
import { CasdoorAuthError } from './casdoor-auth';
import {
  SlotConfigPersistenceError,
  SlotConfigUnavailableError,
} from './slot-config-store';
import {
  LayoutSyncValidationError,
} from '@zterm/shared/workspace/synced-layout';
import {
  SyncedLayoutConflictError,
  SyncedLayoutNotFoundError,
} from './layout-sync-store';
import { asString, serveJson } from './server-helpers';

export function resolvePort() {
  const raw = asString(process.env.ZTERM_TRAVERSAL_PORT || process.env.PORT || '19090');
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : 19090;
}

export function resolveHost() {
  return asString(process.env.ZTERM_TRAVERSAL_HOST || process.env.HOST || '127.0.0.1') || '127.0.0.1';
}

export function resolveStorePath() {
const configured = asString(process.env.ZTERM_TRAVERSAL_STORE_PATH);
if ((configured)) return configured;
const baseDir = asString(process.env.ZTERM_TRAVERSAL_DATA_DIR) || join(homedir(), '.zterm', 'traversal-relay');
return join(baseDir, 'store.json');
}

export function resolveSqlitePath(storePath: string) {
  const configured = asString(process.env.ZTERM_RELAY_SQLITE_PATH);
  if (configured) return configured;
  return join(dirname(storePath), 'relay.db');
}

export function resolveDefaultDeviceQuota(): number {
  const raw = asString(process.env.ZTERM_DEVICE_QUOTA_DEFAULT);
  if (!raw) return 5;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 5;
}

export function resolveUpdatesDir(storePath: string) {
const configured = asString(process.env.ZTERM_TRAVERSAL_UPDATES_DIR || process.env.ZTERM_RELAY_UPDATES_DIR);
return (configured) ? (resolve(configured)) : (join(dirname(storePath), 'updates'));
}

export function resolveBasePath() {
const raw = asString(process.env.ZTERM_TRAVERSAL_BASE_PATH);
if ((!raw || raw === '/')) return '';
const withLeadingSlash = raw.startsWith('/') ? raw : `/${raw}`;
return withLeadingSlash.replace(/\/+$/, '');
}

export function resolveTurnConfig() {
const url = asString(process.env.ZTERM_TURN_URL);
const username = asString(process.env.ZTERM_TURN_USERNAME);
const credential = asString(process.env.ZTERM_TURN_CREDENTIAL);
return (!url) ? (null) : ({ url, username, credential });
}

export function isGetOrHead(request: IncomingMessage) {
  return request.method === 'GET' || request.method === 'HEAD';
}

export const MAX_CLOUD_REQUEST_BYTES = 128 * 1024;

export class ApiRouteError extends Error {
  public constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiRouteError';
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function rejectUnknownBodyKeys(
  body: Record<string, unknown>,
  allowedKeys: readonly string[],
  code: string,
): void {
  const allowed = new Set(allowedKeys);
  for (const key of Object.keys(body)) if ((!allowed.has(key))) throw new ApiRouteError(400, code, `${key}: unknown field`);
}

export function requireMachineString(
  body: Record<string, unknown>,
  key: string,
): string {
const value = asString(body[key]);
if ((!value)) throw new ApiRouteError(400, 'invalid_machine_request', `${key} is required`);
return value;
}

export function extractBearerAccessToken(request: IncomingMessage): string {
const authorization = asString(request.headers.authorization);
return (!authorization.toLowerCase().startsWith('bearer ')) ? ('') : (authorization.slice(7).trim());
}

export async function readLimitedJsonBody(
  request: IncomingMessage,
  errorCode: string,
): Promise<unknown> {
const chunks: Buffer[] = [];
let totalBytes = 0;
let tooLarge = false;
__policyT1: for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buffer.length;
    if ((totalBytes > MAX_CLOUD_REQUEST_BYTES)) {
      tooLarge = true;
      chunks.length = 0;
      continue __policyT1;
    }
        if ((!tooLarge)) chunks.push(buffer);
  }
if ((tooLarge)) throw new ApiRouteError(413, 'request_too_large', 'request body exceeds 128 KiB');
const raw = Buffer.concat(chunks).toString('utf-8');
if ((!raw.trim())) return undefined;
try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new ApiRouteError(400, errorCode, 'request body must be valid JSON');
  }
}

export async function readBoundedJsonObject(
  request: IncomingMessage,
  errorCode: string,
): Promise<Record<string, unknown>> {
const parsed = await readLimitedJsonBody(request, errorCode);
if ((parsed === undefined)) throw new ApiRouteError(400, errorCode, 'request body is required');
if ((!isRecord(parsed))) throw new ApiRouteError(400, errorCode, 'request body must be a JSON object');
return (async () => parsed)();
}

export function sendSlotConfigSuccess(
  response: ServerResponse,
  user: TraversalRelayPublicUser,
  config: CloudSlotState,
): void {
  serveJson(response, {
    ok: true,
    schemaVersion: CLI_SLOT_CONFIG_SCHEMA_VERSION,
    user: { id: user.id },
    config,
  });
}

export function handleApiRouteError(response: ServerResponse, error: unknown): void {
if ((error instanceof ApiRouteError)) {
serveJson(response, {
  ok: false,
  error: { code: error.code, message: error.message },
}, error.statusCode);
return;
}
if ((error instanceof SlotConfigValidationError)) {
serveJson(response, {
  ok: false,
  error: { code: 'invalid_slot_config', message: error.message },
}, 400);
return;
}
if ((error instanceof SlotConfigUnavailableError)) {
serveJson(response, {
  ok: false,
  error: { code: 'slot_config_unavailable', message: 'slot config is unavailable' },
}, 503);
return;
}
if ((error instanceof SlotConfigPersistenceError)) {
serveJson(response, {
  ok: false,
  error: { code: 'persistence_failed', message: 'slot config persistence failed' },
}, 503);
return;
}
if ((error instanceof LayoutSyncValidationError)) {
serveJson(response, {
  ok: false,
  error: { code: 'invalid_layout_sync', message: error.message },
}, 400);
return;
}
if ((error instanceof SyncedLayoutNotFoundError)) {
serveJson(response, {
  ok: false,
  error: { code: error.code, message: error.message },
}, 404);
return;
}
if ((error instanceof SyncedLayoutConflictError)) {
serveJson(response, {
  ok: false,
  error: { code: error.code, message: error.message },
  current: error.current,
}, 409);
return;
}
if ((error instanceof DeviceCleanupRejectedError)) {
serveJson(response, {
  ok: false,
  error: { code: 'device_cleanup_rejected', message: 'device cleanup rejected' },
}, 409);
return;
}
if ((error instanceof MachineIdentityError)) {
serveJson(response, {
  ok: false,
  error: { code: error.code, message: error.message },
}, error.statusCode);
return;
}
if (error instanceof DeviceQuotaExceededError) {
  serveJson(response, {
    ok: false,
    code: error.code,
    error: { code: error.code, message: error.message, used: error.used, limit: error.limit },
  }, error.statusCode);
  return;
}
if (error instanceof RelayDeviceNotFoundError || error instanceof RelayDeviceMergeError) {
  serveJson(response, {
    ok: false,
    code: error.code,
    error: { code: error.code, message: error.message },
  }, error.statusCode);
  return;
}
if (error instanceof CasdoorAuthError) {
  serveJson(response, {
    ok: false,
    code: error.code,
    error: { code: error.code, message: error.message },
  }, error.statusCode);
  return;
}
console.error('relay api request failed', error);
serveJson(response, {
    ok: false,
    error: { code: 'persistence_failed', message: 'relay persistence failed' },
  }, 503);
return undefined;
}

export function parseSlotNumberFromPath(raw: string): number {
if ((!/^[1-9][0-9]*$/.test(raw))) throw new SlotConfigValidationError('slot', 'must be a positive integer');
return Number.parseInt(raw, 10);
}

// Preserve exact opaque identities, but reject values that are only whitespace.
export function assertSlotBindingIdentities(binding: SyncedSlotBinding): void {
  const identities: Array<[string, string]> = [
    ['server.deviceId', binding.server.deviceId],
    ['server.daemonHostId', binding.server.daemonHostId],
    ['session.stableId', binding.session.stableId],
  ];
  for (const [field, value] of identities) if ((value.trim().length === 0)) throw new SlotConfigValidationError(field, 'must not be blank');
}

export function validateCleanupDeviceIds(value: unknown): string[] {
if ((!Array.isArray(value) || value.length < 1 || value.length > 100)) throw new ApiRouteError(
  400,
  'invalid_device_set',
  'deviceIds must contain between 1 and 100 unique exact IDs',
);
const deviceIds: string[] = [];
const seen = new Set<string>();
for (const entry of value) {
        if ((typeof entry !== 'string'
      || entry.length === 0
      || entry.trim() !== entry
      || seen.has(entry))) throw new ApiRouteError(
        400,
        'invalid_device_set',
        'deviceIds must contain between 1 and 100 unique exact IDs',
      );
    seen.add(entry);
    deviceIds.push(entry);
  }
return deviceIds;
}
