// Runtime API error mapping executor; decision tables live in relay-casdoor-server-policy.ts.
import { SlotConfigValidationError } from '@zterm/shared/connection/cli-slot-config';
import { LayoutSyncValidationError } from '@zterm/shared/workspace/synced-layout';
import { CasdoorAuthError } from './casdoor-auth';
import { SyncedLayoutConflictError, SyncedLayoutNotFoundError } from './layout-sync-store';
import { SlotConfigPersistenceError, SlotConfigUnavailableError } from './slot-config-store';
import {
  DeviceQuotaExceededError,
  RelayDeviceMergeError,
  RelayDeviceNotFoundError,
} from './sqlite-store';
import { DeviceCleanupRejectedError, MachineIdentityError } from './store';

// ---------------------------------------------------------------------------
// 5. Declarative API Error Mapper Table
// ---------------------------------------------------------------------------

export interface MappedApiErrorResponse {
  statusCode: number;
  body: Record<string, unknown>;
  logUnexpected: boolean;
}

export interface RelayApiErrorMapperRow {
  readonly id: string;
  readonly match: (error: unknown) => boolean;
  readonly map: (error: unknown) => MappedApiErrorResponse;
}

export function isApiRouteErrorLike(
  error: unknown,
): error is { name: string; statusCode: number; code: string; message: string } {
  return (
    error instanceof Error &&
    error.name === 'ApiRouteError' &&
    typeof (error as { statusCode?: unknown }).statusCode === 'number' &&
    typeof (error as { code?: unknown }).code === 'string'
  );
}

export const RELAY_API_ERROR_MAPPER_TABLE: readonly RelayApiErrorMapperRow[] = [
  {
    id: 'api-route-error',
    match: isApiRouteErrorLike,
    map: (error) => {
      const e = error as { statusCode: number; code: string; message: string };
      return {
        statusCode: e.statusCode,
        body: { ok: false, error: { code: e.code, message: e.message } },
        logUnexpected: false,
      };
    },
  },
  {
    id: 'slot-config-validation',
    match: (error) => error instanceof SlotConfigValidationError,
    map: (error) => ({
      statusCode: 400,
      body: { ok: false, error: { code: 'invalid_slot_config', message: (error as Error).message } },
      logUnexpected: false,
    }),
  },
  {
    id: 'slot-config-unavailable',
    match: (error) => error instanceof SlotConfigUnavailableError,
    map: () => ({
      statusCode: 503,
      body: { ok: false, error: { code: 'slot_config_unavailable', message: 'slot config is unavailable' } },
      logUnexpected: false,
    }),
  },
  {
    id: 'slot-config-persistence',
    match: (error) => error instanceof SlotConfigPersistenceError,
    map: () => ({
      statusCode: 503,
      body: { ok: false, error: { code: 'persistence_failed', message: 'slot config persistence failed' } },
      logUnexpected: false,
    }),
  },
  {
    id: 'layout-sync-validation',
    match: (error) => error instanceof LayoutSyncValidationError,
    map: (error) => ({
      statusCode: 400,
      body: { ok: false, error: { code: 'invalid_layout_sync', message: (error as Error).message } },
      logUnexpected: false,
    }),
  },
  {
    id: 'synced-layout-not-found',
    match: (error) => error instanceof SyncedLayoutNotFoundError,
    map: (error) => {
      const e = error as SyncedLayoutNotFoundError;
      return {
        statusCode: 404,
        body: { ok: false, error: { code: e.code, message: e.message } },
        logUnexpected: false,
      };
    },
  },
  {
    id: 'synced-layout-conflict',
    match: (error) => error instanceof SyncedLayoutConflictError,
    map: (error) => {
      const e = error as SyncedLayoutConflictError;
      return {
        statusCode: 409,
        body: { ok: false, error: { code: e.code, message: e.message }, current: e.current },
        logUnexpected: false,
      };
    },
  },
  {
    id: 'device-cleanup-rejected',
    match: (error) => error instanceof DeviceCleanupRejectedError,
    map: () => ({
      statusCode: 409,
      body: { ok: false, error: { code: 'device_cleanup_rejected', message: 'device cleanup rejected' } },
      logUnexpected: false,
    }),
  },
  {
    id: 'machine-identity-error',
    match: (error) => error instanceof MachineIdentityError,
    map: (error) => {
      const e = error as MachineIdentityError;
      return {
        statusCode: e.statusCode,
        body: { ok: false, error: { code: e.code, message: e.message } },
        logUnexpected: false,
      };
    },
  },
  {
    id: 'device-quota-exceeded',
    match: (error) => error instanceof DeviceQuotaExceededError,
    map: (error) => {
      const e = error as DeviceQuotaExceededError;
      return {
        statusCode: e.statusCode,
        body: {
          ok: false,
          code: e.code,
          error: { code: e.code, message: e.message, used: e.used, limit: e.limit },
        },
        logUnexpected: false,
      };
    },
  },
  {
    id: 'device-not-found-or-merge',
    match: (error) => error instanceof RelayDeviceNotFoundError || error instanceof RelayDeviceMergeError,
    map: (error) => {
      const e = error as RelayDeviceNotFoundError | RelayDeviceMergeError;
      return {
        statusCode: e.statusCode,
        body: { ok: false, code: e.code, error: { code: e.code, message: e.message } },
        logUnexpected: false,
      };
    },
  },
  {
    id: 'casdoor-auth-error',
    match: (error) => error instanceof CasdoorAuthError,
    map: (error) => {
      const e = error as CasdoorAuthError;
      return {
        statusCode: e.statusCode,
        body: { ok: false, code: e.code, error: { code: e.code, message: e.message } },
        logUnexpected: false,
      };
    },
  },
];

export function mapRelayApiError(
  error: unknown,
  table: readonly RelayApiErrorMapperRow[] = RELAY_API_ERROR_MAPPER_TABLE,
): MappedApiErrorResponse {
  const matched = table.find((row) => row.match(error));
  return matched
    ? matched.map(error)
    : {
      statusCode: 503,
      body: { ok: false, error: { code: 'persistence_failed', message: 'relay persistence failed' } },
      logUnexpected: true,
    };
}
