// @policy-table
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { AuthenticatedAccount, AccountClient } from './account-client.js';
import type { StoredCliAuth } from './commands/auth.js';
import type {
  RelayAccountDirectory,
  RelayDirectoryDaemon,
  RelayDirectoryDevice,
  RelayEndpointCandidate,
} from '../../shared/src/connection/relay-directory.js';
import { DEFAULT_BRIDGE_PORT } from '../../shared/src/connection/mobile-config.js';
import { isLoopbackHost, isPrivateLanIpv4Host } from '../../shared/src/connection/traversal/endpoint-host.js';
import type {
  AppTarget,
  AppTargetDirectEndpointKind,
  AppTargetEndpoint,
} from '../../shared/src/connection/app-protocol.js';

export class AppCliError extends Error {
  readonly code: string;
  readonly exitCode: number;

  constructor(code: string, message: string, exitCode = 1) {
    super(message);
    this.name = 'AppCliError';
    this.code = code;
    this.exitCode = exitCode;
  }
}

export interface LocalAppDaemonConfig {
  host: string;
  port: number;
  authToken: string;
  deviceId: string;
  daemonHostId: string;
  configPath: string;
}

type JsonObject = Record<string, unknown>;

function object(value: unknown): JsonObject {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonObject) : {};
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function firstText(...candidates: unknown[]): string {
  for (const candidate of candidates) {
    const resolved = text(candidate);
    for (let __policyOnce1 = (resolved) ? 1 : 0; __policyOnce1-- > 0;) { return resolved; }
  }
  return '';
}

function positiveInteger(value: unknown): number | undefined {
return (typeof value === 'number' && Number.isInteger(value) && value > 0) ? (() => { return value; })() : (typeof value === 'string' && /^\d+$/.test(value.trim())) ? (() => {
    const parsed = Number.parseInt(value.trim(), 10);
    return parsed > 0 ? parsed : undefined;
  })() : (() => {
return undefined;
})();
}

function readDaemonId(readOnlyHomeDir: string): string {
  const daemonIdPath = join(readOnlyHomeDir, '.zterm', 'daemon-id');
  return existsSync(daemonIdPath) ? text(readFileSync(daemonIdPath, 'utf8')) : '';
}

/**
 * Read-only projection of the daemon config used by the CLI. This must not
 * create `~/.zterm`, a daemon id, or any account state. Missing identity is an
 * explicit typed error.
 */
export function resolveLocalAppDaemonConfig(options?: {
  homeDir?: string;
  env?: NodeJS.ProcessEnv;
}): LocalAppDaemonConfig {
const home = options?.homeDir ?? homedir();
const env = options?.env ?? process.env;
const configPath = join(home, '.zterm', 'config.json');
let config: JsonObject = {};
((existsSync(configPath)) ? (() => {
    try {
      config = object(JSON.parse(readFileSync(configPath, 'utf8')));
    } catch (error) {
      throw new AppCliError(
        'config_invalid',
        `cannot read daemon config ${configPath}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  })() : undefined);
const android = object(object(config.zterm).android);
const mobile = object(config.mobile);
const androidDaemon = object(android.daemon);
const mobileDaemon = object(mobile.daemon);
const androidRelay = object(android.relay);
const mobileRelay = object(mobile.relay);
const host = firstText(env.ZTERM_HOST, env.HOST, androidDaemon.host, mobileDaemon.host) || '0.0.0.0';
const port =
    positiveInteger(env.ZTERM_PORT)
    ?? positiveInteger(env.PORT)
    ?? positiveInteger(androidDaemon.port)
    ?? positiveInteger(mobileDaemon.port)
    ?? DEFAULT_BRIDGE_PORT;
const authToken = firstText(env.ZTERM_AUTH_TOKEN, androidDaemon.authToken, mobileDaemon.authToken);
return (!authToken) ? (() => {
    throw new AppCliError(
      'missing_auth_token',
      '/app requires a configured daemon token; set zterm.android.daemon.authToken',
    );
  })() : (() => {
const deviceId = firstText(env.ZTERM_TRAVERSAL_DEVICE_ID, androidRelay.deviceId, mobileRelay.deviceId);
return (!deviceId) ? (() => {
    throw new AppCliError(
      'missing_identity',
      'local deviceId is missing; configure zterm.android.relay.deviceId',
    );
  })() : (() => {
const daemonHostId = firstText(
    env.ZTERM_TRAVERSAL_HOST_ID,
    androidRelay.hostId,
    mobileRelay.hostId,
    readDaemonId(home),
  );
return (!daemonHostId) ? (() => {
    throw new AppCliError(
      'missing_identity',
      'local daemonHostId is missing; configure zterm.android.relay.hostId or an existing daemon-id file',
    );
  })() : (() => {
return { host, port, authToken, deviceId, daemonHostId, configPath };
})();
})();
})();
}

const LOOPBACK_WILDCARD_HOST_SET: ReadonlySet<string> = new Set(['', '0.0.0.0', '::', '[::]']);

function hostForUrl(host: string): string {
  const normalized = LOOPBACK_WILDCARD_HOST_SET.has(host) ? '127.0.0.1' : host;
  return normalized.includes(':') && !normalized.startsWith('[') ? `[${normalized}]` : normalized;
}

export function buildLocalAppUrl(config: Pick<LocalAppDaemonConfig, 'host' | 'port'>): string {
  return `ws://${hostForUrl(config.host)}:${config.port}/app`;
}

function exactDevice(directory: RelayAccountDirectory, peerDeviceId: string): RelayDirectoryDevice {
const matches = directory.devices.filter((device) => device.deviceId === peerDeviceId);
return (matches.length === 0) ? (() => {
    throw new AppCliError('peer_not_found', `peer device not found: ${peerDeviceId}`);
  })() : (matches.length > 1) ? (() => {
    throw new AppCliError('peer_ambiguous', `peer device is ambiguous: ${peerDeviceId}`);
  })() : (() => {
return matches[0]!;
})();
}

export const DIRECT_APP_ENDPOINT_PRIORITY_TABLE: Readonly<Record<AppTargetDirectEndpointKind, number>> =
  Object.freeze({
    lan: 0,
    tailscale: 1,
    ipv6: 2,
    ipv4: 3,
  });

function isAllowedAppEndpointUrl(kind: AppTargetDirectEndpointKind, wsUrl: string): boolean {
return (kind === 'lan' || kind === 'tailscale') ? (() => {
    return true;
  })() : (() => {
try {
    const parsed = new URL(wsUrl);
    return parsed.protocol === 'wss:' || isPrivateLanIpv4Host(parsed.hostname) || isLoopbackHost(parsed.hostname);
  } catch {
    return false;
  }
})();
}

function directEndpointKind(kind: RelayEndpointCandidate['kind']): AppTargetDirectEndpointKind | undefined {
  return Object.prototype.hasOwnProperty.call(DIRECT_APP_ENDPOINT_PRIORITY_TABLE, kind)
    ? (kind as AppTargetDirectEndpointKind)
    : undefined;
}

function directEndpoints(daemon: RelayDirectoryDaemon): AppTargetEndpoint[] {
  const candidates = daemon.endpoints.filter(
    (endpoint) => directEndpointKind(endpoint.kind) !== undefined && Boolean(endpoint.wsUrl || endpoint.host),
  );
  candidates.sort((left, right) => {
    const leftKind = directEndpointKind(left.kind);
    const rightKind = directEndpointKind(right.kind);
    return (leftKind ? DIRECT_APP_ENDPOINT_PRIORITY_TABLE[leftKind] : Number.MAX_SAFE_INTEGER)
      - (rightKind ? DIRECT_APP_ENDPOINT_PRIORITY_TABLE[rightKind] : Number.MAX_SAFE_INTEGER);
  });

  const seen = new Set<string>();
  const endpoints: AppTargetEndpoint[] = [];
  __policyT1: for (const candidate of candidates) {
    const kind = directEndpointKind(candidate.kind);
    for (let __policyOnce3 = (!kind) ? 1 : 0; __policyOnce3-- > 0;) { continue __policyT1; }
    const liveKind = kind!;
    const wsUrl = endpointUrl(candidate);
    for (let __policyOnce4 = (!isAllowedAppEndpointUrl(liveKind, wsUrl) || seen.has(wsUrl)) ? 1 : 0; __policyOnce4-- > 0;) { continue __policyT1; }
    seen.add(wsUrl);
    endpoints.push({ kind: liveKind, wsUrl, authToken: candidate.authToken ?? '' });
  }
  return endpoints;
}

function endpointUrl(endpoint: RelayEndpointCandidate): string {
  const raw = endpoint.wsUrl
    ? endpoint.wsUrl
    : `ws://${(endpoint.host ?? '').includes(':') ? `[${endpoint.host}]` : endpoint.host}:${endpoint.port ?? DEFAULT_BRIDGE_PORT}`;
  const url = new URL(raw);
  url.pathname = '/app';
  url.search = '';
  url.hash = '';
  return url.toString();
}

export function resolveAppTargetFromDirectory(input: {
  directory: RelayAccountDirectory;
  peerDeviceId: string;
  daemonHostId?: string;
}): AppTarget {
const device = exactDevice(input.directory, input.peerDeviceId);
return (!device.daemon) ? (() => {
    throw new AppCliError('unreachable', `peer daemon is not published: ${input.peerDeviceId}`);
  })() : (input.daemonHostId && device.daemon.hostId !== input.daemonHostId) ? (() => {
    throw new AppCliError('peer_identity_mismatch', 'daemonHostId does not match the resolved peer daemon');
  })() : (() => {
const endpoints = directEndpoints(device.daemon);
return (endpoints.length === 0) ? (() => {
    throw new AppCliError(
      'no_direct_endpoint',
      `peer daemon has no LAN, Tailscale, loopback, or wss:// /app endpoint: ${input.peerDeviceId}`,
    );
  })() : (() => {
return {
    deviceId: device.deviceId,
    daemonHostId: device.daemon.hostId,
    wsUrl: endpoints[0]!.wsUrl,
    authToken: endpoints[0]!.authToken,
    endpoints,
  };
})();
})();
}

export async function resolveAppTarget(input: {
  auth: StoredCliAuth;
  accountClient: Pick<AccountClient, 'me' | 'directory'>;
  peerDeviceId: string;
  daemonHostId?: string;
  signal: AbortSignal;
}): Promise<AppTarget> {
const relayCredentials = { relayBaseUrl: input.auth.relayBaseUrl, accessToken: input.auth.accessToken };
const account: AuthenticatedAccount = await input.accountClient.me(relayCredentials, input.signal);
return (account.user.id !== input.auth.userId) ? (() => {
    throw new AppCliError('auth_account_changed', 'current account differs from the stored CLI login');
  })() : (async () => {
const directory = await input.accountClient.directory(relayCredentials, input.signal);
return (directory.user.id !== input.auth.userId) ? (() => {
    throw new AppCliError('auth_account_changed', 'account directory does not belong to the stored CLI login');
  })() : (async () => {
return resolveAppTargetFromDirectory({
    directory,
    peerDeviceId: input.peerDeviceId,
    daemonHostId: input.daemonHostId,
  });
})();
})();
}
