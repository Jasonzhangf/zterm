// @policy-table
import { ok, strictEqual } from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { evalNetworkWasm } from '@zterm/shared/remote-window/zterm-network-wasm';
import { ApiRouteError, isRecord } from './http-api-helpers';

const SCOPE_BY_METHOD = { GET: 'read', POST: 'publish' } as const;
export type FlClashOtaMethod = keyof typeof SCOPE_BY_METHOD;
type GrantKey = readonly [userId: string, appId: string, scope: string];
type GrantRow = { key: GrantKey; allowed: true } | { allowed: false };

function forbidden(): ApiRouteError {
  return new ApiRouteError(403, 'flclash_ota_forbidden', 'FlClash OTA permission required');
}

function parseGrantField(value: unknown): string {
  ok(typeof value === 'string');
  return value;
}

function parseGrant(value: unknown): GrantRow {
  ok(isRecord(value));
  // Match the tuple as one value. A literal '*' inside a grant must never be a LUT wildcard.
  const key: GrantKey = [parseGrantField(value.userId), parseGrantField(value.appId), parseGrantField(value.scope)];
  return { key, allowed: true };
}

async function readGrantTable(): Promise<GrantRow[]> {
  const path = process.env.ZTERM_FLCLASH_OTA_GRANTS_PATH;
  ok(path, forbidden());
  try {
    const config: unknown = JSON.parse(await readFile(path, 'utf8'));
    ok(isRecord(config));
    strictEqual(config.schemaVersion, 1);
    ok(Array.isArray(config.grants));
    const table = Array.from(config.grants, parseGrant);
    table.push({ allowed: false });
    return table;
  } catch {
    throw forbidden();
  }
}

export async function requireFlClashOtaAccess(userId: string, method: FlClashOtaMethod): Promise<void> {
  const table = await readGrantTable();
  const key: GrantKey = [userId, 'flclash', SCOPE_BY_METHOD[method]];
  const request = { table, input: { key } };
  const decision = evalNetworkWasm<typeof request, GrantRow>('android_workspace_decide_ordered', request);
  strictEqual(decision.allowed, true, forbidden());
}
