// @policy-table
import { DEFAULT_BRIDGE_PORT } from './mobile-config';
import { resolveEffectiveBridgePort, resolveNormalizedBridgeHost } from './bridge-endpoint';
import type { EditableHost } from './types';
import { evalNetworkWasm } from '../remote-window/zterm-network-wasm';

const CONNECTION_SHARE_KIND = 'zterm.connection-config';
const CONNECTION_SHARE_SCHEMA_VERSION = 1;
const CONNECTION_SHARE_URL_PREFIX = 'zterm://connection/import?payload=';
const CONNECTION_SHARE_WEB_URL_PREFIX = 'https://zterm.app/connection/import?payload=';

export interface ConnectionConfigSharePayload {
  kind: typeof CONNECTION_SHARE_KIND;
  schemaVersion: typeof CONNECTION_SHARE_SCHEMA_VERSION;
  exportedAt: number;
  hosts: EditableHost[];
  quickActions: ConnectionConfigShareQuickAction[];
  shortcutActions: ConnectionConfigShareShortcutAction[];
  host?: EditableHost;
}

export interface ConnectionConfigShareQuickAction {
  id: string;
  label: string;
  sequence: string;
  order: number;
}

export interface ConnectionConfigShareShortcutAction {
  id: string;
  label: string;
  sequence: string;
  order: number;
  row: 'top-scroll' | 'bottom-scroll';
}

export type ConnectionConfigShareParseResult =
  | {
      ok: true;
      payload: ConnectionConfigSharePayload;
      hosts: EditableHost[];
      host: EditableHost;
      quickActions: ConnectionConfigShareQuickAction[];
      shortcutActions: ConnectionConfigShareShortcutAction[];
    }
  | { ok: false; error: string };

interface WasmShareActionsOutcome {
  quickActions: ConnectionConfigShareQuickAction[];
  shortcutActions: ConnectionConfigShareShortcutAction[];
}

function normalizeShareActions(quickActionsInput: unknown, shortcutActionsInput: unknown): WasmShareActionsOutcome {
  return evalNetworkWasm<
    { quickActions: unknown; shortcutActions: unknown },
    WasmShareActionsOutcome
  >('connection_share_normalize_actions', {
    quickActions: quickActionsInput ?? null,
    shortcutActions: shortcutActionsInput ?? null,
  });
}

interface WasmShareHost {
  name: string;
  bridgeHost: string;
  bridgePort: number;
  daemonHostId: string | null;
  sessionName: string;
  authToken: string;
  relayHostId: string | null;
  relayDeviceId: string | null;
  tailscaleHost: string | null;
  ipv6Host: string | null;
  ipv4Host: string | null;
  signalUrl: string | null;
  transportMode: 'auto' | 'websocket' | 'webrtc';
  authType: 'password';
  tags: string[];
  pinned: boolean;
  autoCommand: string;
}

interface WasmShareHostOutcome {
  valid: boolean;
  host: WasmShareHost | null;
}

function toBase64Url(value: string) {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  const btoaFn = globalThis.btoa;
  const base64 = typeof btoaFn === 'function'
    ? btoaFn(binary)
    : (globalThis as unknown as { Buffer: { from(input: Uint8Array): { toString(encoding: string): string } } })
      .Buffer
      .from(bytes)
      .toString('base64');
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(value: string) {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
  const atobFn = globalThis.atob;
  const binary = typeof atobFn === 'function'
    ? atobFn(padded)
    : (globalThis as unknown as { Buffer: { from(input: string, encoding: string): { toString(encoding: string): string } } })
      .Buffer
      .from(padded, 'base64')
      .toString('binary');
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

export function normalizeConnectionConfigShareHost(input: unknown): EditableHost | null {
const candidate = input !== null && typeof input === 'object'
    ? input as Partial<EditableHost>
    : null;
const rawBridgeHost = candidate && typeof candidate.bridgeHost === 'string'
    ? candidate.bridgeHost.trim()
    : '';
const rawBridgePort = candidate
    && typeof candidate.bridgePort === 'number'
    && Number.isFinite(candidate.bridgePort)
    ? candidate.bridgePort
    : DEFAULT_BRIDGE_PORT;
const bridgePort = resolveEffectiveBridgePort({
    bridgeHost: rawBridgeHost,
    bridgePort: rawBridgePort,
  });
const bridgeHost = resolveNormalizedBridgeHost({
    bridgeHost: rawBridgeHost,
    bridgePort,
  });
const outcome = evalNetworkWasm<
    { candidate: unknown; bridgeHost: string; bridgePort: number },
    WasmShareHostOutcome
  >('connection_share_normalize_host_fields', {
    candidate: input ?? null,
    bridgeHost,
    bridgePort,
  });
return (!outcome.valid || !outcome.host) ? (() => {
    return null;
  })() : (() => {
const host = outcome.host;
return {
    name: host.name,
    bridgeHost: host.bridgeHost,
    bridgePort: host.bridgePort,
    daemonHostId: host.daemonHostId ?? undefined,
    sessionName: host.sessionName,
    authToken: host.authToken,
    relayHostId: host.relayHostId ?? undefined,
    relayDeviceId: host.relayDeviceId ?? undefined,
    tailscaleHost: host.tailscaleHost ?? undefined,
    ipv6Host: host.ipv6Host ?? undefined,
    ipv4Host: host.ipv4Host ?? undefined,
    signalUrl: host.signalUrl ?? undefined,
    transportMode: host.transportMode,
    authType: host.authType,
    tags: host.tags,
    pinned: host.pinned,
    autoCommand: host.autoCommand,
    lastConnected: undefined,
    password: undefined,
    privateKey: undefined,
  };
})();
}

export function buildConnectionConfigSharePayload(options: {
  host?: EditableHost;
  hosts?: EditableHost[];
  quickActions?: ConnectionConfigShareQuickAction[];
  shortcutActions?: ConnectionConfigShareShortcutAction[];
  exportedAt: number;
}): ConnectionConfigSharePayload {
const sourceHosts = options.host ? [options.host] : (options.hosts || []);
const hosts = sourceHosts
    .map((host) => normalizeConnectionConfigShareHost(host))
    .filter((host): host is EditableHost => host !== null);
return (hosts.length === 0 || hosts.length !== sourceHosts.length) ? (() => {
    throw new Error('invalid connection config share hosts');
  })() : (() => {
const actions = normalizeShareActions(options.quickActions, options.shortcutActions);
return {
    kind: CONNECTION_SHARE_KIND,
    schemaVersion: CONNECTION_SHARE_SCHEMA_VERSION,
    exportedAt: options.exportedAt,
    hosts,
    quickActions: actions.quickActions,
    shortcutActions: actions.shortcutActions,
  };
})();
}

export function encodeConnectionConfigSharePayload(payload: ConnectionConfigSharePayload) {
  return toBase64Url(JSON.stringify(payload));
}

export function buildConnectionConfigShareLink(options: {
  host?: EditableHost;
  hosts?: EditableHost[];
  quickActions?: ConnectionConfigShareQuickAction[];
  shortcutActions?: ConnectionConfigShareShortcutAction[];
  exportedAt: number;
  linkKind?: 'app' | 'web';
}) {
  const payload = buildConnectionConfigSharePayload({
    host: options.host,
    hosts: options.hosts,
    quickActions: options.quickActions,
    shortcutActions: options.shortcutActions,
    exportedAt: options.exportedAt,
  });
  const encoded = encodeConnectionConfigSharePayload(payload);
  const prefix = options.linkKind === 'web' ? CONNECTION_SHARE_WEB_URL_PREFIX : CONNECTION_SHARE_URL_PREFIX;
  return `${prefix}${encoded}`;
}

function extractEncodedPayload(input: string) {
const raw = input.trim();
return (!raw) ? (() => {
    return null;
  })() : (!raw.includes('://') && !raw.includes('?')) ? (() => {
    return raw;
  })() : (() => {
try {
    const url = new URL(raw);
    const isSupportedUrl = (
      url.protocol === 'zterm:'
      && url.hostname === 'connection'
      && url.pathname === '/import'
    ) || (
      url.protocol === 'https:'
      && url.hostname === 'zterm.app'
      && url.pathname === '/connection/import'
    );
    for (let __policyOnce1 = (!isSupportedUrl) ? 1 : 0; __policyOnce1-- > 0;) {
      return null;
    }
    return url.searchParams.get('payload');
  } catch {
    return null;
  }
})();
}

export function parseConnectionConfigShareLink(input: string): ConnectionConfigShareParseResult {
const encoded = extractEncodedPayload(input);
return (!encoded) ? (() => {
    return { ok: false, error: 'connection share link is missing payload' };
  })() : (() => {
let decoded: unknown;
try {
    decoded = JSON.parse(fromBase64Url(encoded));
  } catch (error) {
    return {
      ok: false,
      error: `connection share payload is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
return (!decoded || typeof decoded !== 'object') ? (() => {
    return { ok: false, error: 'connection share payload must be an object' };
  })() : (() => {
const candidate = decoded as Partial<ConnectionConfigSharePayload>;
return (candidate.kind !== CONNECTION_SHARE_KIND || candidate.schemaVersion !== CONNECTION_SHARE_SCHEMA_VERSION) ? (() => {
    return { ok: false, error: 'connection share payload schema is unsupported' };
  })() : (typeof candidate.exportedAt !== 'number' || !Number.isFinite(candidate.exportedAt)) ? (() => {
    return { ok: false, error: 'connection share payload exportedAt is invalid' };
  })() : (() => {
const rawHosts = Array.isArray(candidate.hosts) ? candidate.hosts : (candidate.host ? [candidate.host] : []);
return (rawHosts.length === 0) ? (() => {
    return { ok: false, error: 'connection share payload hosts are missing' };
  })() : (() => {
const hosts = rawHosts
    .map((host) => normalizeConnectionConfigShareHost(host))
    .filter((host): host is EditableHost => host !== null);
return (hosts.length !== rawHosts.length) ? (() => {
    return { ok: false, error: 'connection share payload host is invalid' };
  })() : (() => {
const actions = normalizeShareActions(candidate.quickActions, candidate.shortcutActions);
return {
    ok: true,
    payload: {
      kind: CONNECTION_SHARE_KIND,
      schemaVersion: CONNECTION_SHARE_SCHEMA_VERSION,
      exportedAt: candidate.exportedAt,
      hosts,
      quickActions: actions.quickActions,
      shortcutActions: actions.shortcutActions,
    },
    hosts,
    host: hosts[0]!,
    quickActions: actions.quickActions,
    shortcutActions: actions.shortcutActions,
  };
})();
})();
})();
})();
})();
}
