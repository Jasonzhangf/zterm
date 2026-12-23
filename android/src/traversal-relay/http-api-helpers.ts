// @policy-table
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
return (configured) ? (() => {
    return configured;
  })() : (() => {
const baseDir = asString(process.env.ZTERM_TRAVERSAL_DATA_DIR) || join(homedir(), '.zterm', 'traversal-relay');
return join(baseDir, 'store.json');
})();
}

export function resolveUpdatesDir(storePath: string) {
const configured = asString(process.env.ZTERM_TRAVERSAL_UPDATES_DIR || process.env.ZTERM_RELAY_UPDATES_DIR);
return (configured) ? (() => {
    return resolve(configured);
  })() : (() => {
return join(dirname(storePath), 'updates');
})();
}

export function resolveBasePath() {
const raw = asString(process.env.ZTERM_TRAVERSAL_BASE_PATH);
return (!raw || raw === '/') ? (() => {
    return '';
  })() : (() => {
const withLeadingSlash = raw.startsWith('/') ? raw : `/${raw}`;
return withLeadingSlash.replace(/\/+$/, '');
})();
}

export function resolveTurnConfig() {
const url = asString(process.env.ZTERM_TURN_URL);
const username = asString(process.env.ZTERM_TURN_USERNAME);
const credential = asString(process.env.ZTERM_TURN_CREDENTIAL);
return (!url) ? (() => {
    return null;
  })() : (() => {
return { url, username, credential };
})();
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
  for (const key of Object.keys(body)) {
    ((!allowed.has(key)) ? (() => {
      throw new ApiRouteError(400, code, `${key}: unknown field`);
    })() : undefined);
  }
}

export function requireMachineString(
  body: Record<string, unknown>,
  key: string,
): string {
const value = asString(body[key]);
return (!value) ? (() => {
    throw new ApiRouteError(400, 'invalid_machine_request', `${key} is required`);
  })() : (() => {
return value;
})();
}

export function extractBearerAccessToken(request: IncomingMessage): string {
const authorization = asString(request.headers.authorization);
return (!authorization.toLowerCase().startsWith('bearer ')) ? (() => {
    return '';
  })() : (() => {
return authorization.slice(7).trim();
})();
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
    for (let __policyOnce2 = (totalBytes > MAX_CLOUD_REQUEST_BYTES) ? 1 : 0; __policyOnce2-- > 0;) {
      tooLarge = true;
      chunks.length = 0;
      continue __policyT1;
    }
    ((!tooLarge) ? (() => {
      chunks.push(buffer);
    })() : undefined);
  }
return (tooLarge) ? (() => {
    throw new ApiRouteError(413, 'request_too_large', 'request body exceeds 128 KiB');
  })() : (() => {
const raw = Buffer.concat(chunks).toString('utf-8');
return (!raw.trim()) ? (() => {
    return undefined;
  })() : (() => {
try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new ApiRouteError(400, errorCode, 'request body must be valid JSON');
  }
})();
})();
}

export async function readBoundedJsonObject(
  request: IncomingMessage,
  errorCode: string,
): Promise<Record<string, unknown>> {
const parsed = await readLimitedJsonBody(request, errorCode);
return (parsed === undefined) ? (() => {
    throw new ApiRouteError(400, errorCode, 'request body is required');
  })() : (!isRecord(parsed)) ? (() => {
    throw new ApiRouteError(400, errorCode, 'request body must be a JSON object');
  })() : (async () => {
return parsed;
})();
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
return (error instanceof ApiRouteError) ? (() => {
    serveJson(response, {
      ok: false,
      error: { code: error.code, message: error.message },
    }, error.statusCode);
    return;
  })() : (error instanceof SlotConfigValidationError) ? (() => {
    serveJson(response, {
      ok: false,
      error: { code: 'invalid_slot_config', message: error.message },
    }, 400);
    return;
  })() : (error instanceof SlotConfigUnavailableError) ? (() => {
    serveJson(response, {
      ok: false,
      error: { code: 'slot_config_unavailable', message: 'slot config is unavailable' },
    }, 503);
    return;
  })() : (error instanceof SlotConfigPersistenceError) ? (() => {
    serveJson(response, {
      ok: false,
      error: { code: 'persistence_failed', message: 'slot config persistence failed' },
    }, 503);
    return;
  })() : (error instanceof LayoutSyncValidationError) ? (() => {
    serveJson(response, {
      ok: false,
      error: { code: 'invalid_layout_sync', message: error.message },
    }, 400);
    return;
  })() : (error instanceof SyncedLayoutNotFoundError) ? (() => {
    serveJson(response, {
      ok: false,
      error: { code: error.code, message: error.message },
    }, 404);
    return;
  })() : (error instanceof SyncedLayoutConflictError) ? (() => {
    serveJson(response, {
      ok: false,
      error: { code: error.code, message: error.message },
      current: error.current,
    }, 409);
    return;
  })() : (error instanceof DeviceCleanupRejectedError) ? (() => {
    serveJson(response, {
      ok: false,
      error: { code: 'device_cleanup_rejected', message: 'device cleanup rejected' },
    }, 409);
    return;
  })() : (error instanceof MachineIdentityError) ? (() => {
    serveJson(response, {
      ok: false,
      error: { code: error.code, message: error.message },
    }, error.statusCode);
    return;
  })() : (() => {
console.error('relay api request failed', error);
serveJson(response, {
    ok: false,
    error: { code: 'persistence_failed', message: 'relay persistence failed' },
  }, 503);
})();
}

export function parseSlotNumberFromPath(raw: string): number {
return (!/^[1-9][0-9]*$/.test(raw)) ? (() => {
    throw new SlotConfigValidationError('slot', 'must be a positive integer');
  })() : (() => {
return Number.parseInt(raw, 10);
})();
}

// Preserve exact opaque identities, but reject values that are only whitespace.
export function assertSlotBindingIdentities(binding: SyncedSlotBinding): void {
  const identities: Array<[string, string]> = [
    ['server.deviceId', binding.server.deviceId],
    ['server.daemonHostId', binding.server.daemonHostId],
    ['session.stableId', binding.session.stableId],
  ];
  for (const [field, value] of identities) {
    ((value.trim().length === 0) ? (() => {
      throw new SlotConfigValidationError(field, 'must not be blank');
    })() : undefined);
  }
}

export function validateCleanupDeviceIds(value: unknown): string[] {
return (!Array.isArray(value) || value.length < 1 || value.length > 100) ? (() => {
    throw new ApiRouteError(
      400,
      'invalid_device_set',
      'deviceIds must contain between 1 and 100 unique exact IDs',
    );
  })() : (() => {
const deviceIds: string[] = [];
const seen = new Set<string>();
for (const entry of value) {
    ((typeof entry !== 'string'
      || entry.length === 0
      || entry.trim() !== entry
      || seen.has(entry)) ? (() => {
      throw new ApiRouteError(
        400,
        'invalid_device_set',
        'deviceIds must contain between 1 and 100 unique exact IDs',
      );
    })() : undefined);
    seen.add(entry);
    deviceIds.push(entry);
  }
return deviceIds;
})();
}
