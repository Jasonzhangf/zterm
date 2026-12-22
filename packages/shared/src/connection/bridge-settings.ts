// @policy-table
import { DEFAULT_TERMINAL_CACHE_LINES, WTERM_CONFIG_DISPLAY_PATH } from './mobile-config.ts';
import { isLikelyTailscaleHost } from './network-target.ts';
import { DEFAULT_BRIDGE_PORT } from './mobile-config.ts';
import { DEFAULT_TERMINAL_THEME_ID, normalizeTerminalThemeId, type TerminalThemeId } from '../terminal/theme.ts';
import {
  buildBridgeEndpointKey,
  formatBridgeEndpointLabel,
  resolveEffectiveBridgePort,
  resolveNormalizedBridgeHost,
} from './bridge-endpoint';
import {
  BRIDGE_DEFAULT_SERVER_RESOLVE_CHIPS,
  BRIDGE_DEFAULT_SERVER_RESOLVE_TABLE,
  BRIDGE_DRAWER_FILTER_MODE_CHIPS,
  BRIDGE_DRAWER_FILTER_MODE_TABLE,
  BRIDGE_SERVER_CANONICAL_SCORE_CHIPS,
  BRIDGE_SERVER_CANONICAL_SCORE_TABLE,
  BRIDGE_SERVER_NAME_NORMALIZE_CHIPS,
  BRIDGE_SERVER_NAME_NORMALIZE_TABLE,
} from './bridge-settings-chips';

export interface BridgeServerPreset {
  id: string;
  name: string;
  targetHost: string;
  targetPort: number;
  authToken?: string;
  relayHostId?: string;
  relayDeviceId?: string;
  relayDeviceName?: string;
}

export type TerminalWidthMode = 'adaptive-phone' | 'mirror-fixed';
export type TerminalSessionGroupLayoutMode = 'auto' | 'horizontal' | 'vertical';
export type TerminalShellSkin = 'auto' | 'light' | 'blue' | 'black';
export type TerminalFontSize = 'minimum' | 'small' | 'medium' | 'large';

export interface SessionDrawerFilterSettings {
  version: 2;
  mode: 'all' | 'only-master' | 'hide-worker';
  hiddenSessionNames: string[];
}

export const TERMINAL_FONT_SIZE_OPTIONS = [
  { id: 'minimum', label: '最小', pixels: 10 },
  { id: 'small', label: '小', pixels: 12 },
  { id: 'medium', label: '中', pixels: 14 },
  { id: 'large', label: '大', pixels: 16 },
] as const;

export function resolveTerminalFontSizePx(size: TerminalFontSize | undefined) {
  return TERMINAL_FONT_SIZE_OPTIONS.find((option) => option.id === size)?.pixels
    || TERMINAL_FONT_SIZE_OPTIONS[0].pixels;
}

export const TERMINAL_SHELL_SKIN_OPTIONS: Array<{
  id: TerminalShellSkin;
  label: string;
  description: string;
}> = [
  {
    id: 'auto',
    label: '自动',
    description: '按本地日出日落时段自动切换白底和黑底。',
  },
  {
    id: 'light',
    label: '全白底',
    description: '跟主页一致的白灰外壳，适合默认日常使用。',
  },
  {
    id: 'blue',
    label: '全蓝底',
    description: '保留深蓝立体按钮，但整套 shell 统一深色。',
  },
  {
    id: 'black',
    label: '全黑底',
    description: '更接近传统暗色终端，降低暗环境眩光。',
  },
];

export interface TraversalRelayClientSettings {
  relayBaseUrl: string;
  accessToken: string;
  userId: string;
  username: string;
  deviceId: string;
  deviceName: string;
  platform: string;
  wsDevicesUrl: string;
  wsHostUrl: string;
  wsClientUrl: string;
  turnUrl: string;
  turnUsername: string;
  turnCredential: string;
  updatedAt: number;
}

export interface BridgeSettings {
  targetHost: string;
  targetPort: number;
  targetAuthToken?: string;
  signalUrl: string;
  turnServerUrl: string;
  turnUsername: string;
  turnCredential: string;
  transportMode: 'auto' | 'websocket' | 'webrtc';
  terminalCacheLines: number;
  terminalThemeId: TerminalThemeId;
  terminalShellSkin?: TerminalShellSkin;
  raisedControls?: boolean;
  terminalFontSize?: TerminalFontSize;
  terminalWidthMode: TerminalWidthMode;
  terminalSessionGroupLayoutMode?: TerminalSessionGroupLayoutMode;
  /** Working directory for new tmux sessions. Defaults to $HOME on the daemon. */
  cwd?: string;
  shortcutSmartSort: boolean;
  servers: BridgeServerPreset[];
  defaultServerId?: string;
  traversalRelay?: TraversalRelayClientSettings;
  traversalPathPriority?: ('lan' | 'tailscale' | 'ipv6' | 'ipv4' | 'rtc-direct' | 'rtc-relay')[];
  sessionDrawerFilter?: SessionDrawerFilterSettings;
  monitorSettings?: MonitorSettings;
}

export interface MonitorEndpointNode {
  id: string;
  name: string;
  metricsUrl?: string;
  webUiUrl?: string;
}

export interface MonitorSettings {
  rccHealthUrl?: string;
  routerNodes?: MonitorEndpointNode[];
  vpsNodes?: MonitorEndpointNode[];
  enableCrossModuleAlertBadge: boolean;
  pollIntervalSec: 0 | 5 | 15 | 30;
}

export const MIN_TERMINAL_CACHE_LINES = 200;

export const DEFAULT_BRIDGE_SETTINGS: BridgeSettings = {
  targetHost: '',
  targetPort: DEFAULT_BRIDGE_PORT,
  targetAuthToken: '',
  signalUrl: '',
  turnServerUrl: '',
  turnUsername: '',
  turnCredential: '',
  transportMode: 'auto',
  terminalCacheLines: DEFAULT_TERMINAL_CACHE_LINES,
  terminalThemeId: DEFAULT_TERMINAL_THEME_ID,
  terminalShellSkin: 'auto',
  raisedControls: false,
  terminalFontSize: 'minimum',
  terminalWidthMode: 'adaptive-phone',
  terminalSessionGroupLayoutMode: 'auto',
  cwd: undefined,
  shortcutSmartSort: true,
  servers: [],
  defaultServerId: undefined,
  traversalRelay: undefined,
};

export function buildDaemonStartCommand(settings: BridgeSettings) {
  const target = settings.targetHost?.trim()
    ? formatBridgeEndpointLabel({
        bridgeHost: settings.targetHost,
        bridgePort: settings.targetPort,
      })
    : '默认监听配置';
  return `zterm-daemon start  # auth from ${WTERM_CONFIG_DISPLAY_PATH} (${target})`;
}

export function formatBridgeTarget(settings: BridgeSettings) {
return (!settings.targetHost.trim()) ? (() => {
    return `未设置:${settings.targetPort || DEFAULT_BRIDGE_PORT}`;
  })() : (() => {
return formatBridgeEndpointLabel({
    bridgeHost: settings.targetHost,
    bridgePort: settings.targetPort,
  });
})();
}

export function buildServerPresetId(targetHost: string, targetPort: number) {
  return buildBridgeEndpointKey({
    bridgeHost: targetHost,
    bridgePort: targetPort,
  });
}

export function resolveBridgePresetDaemonHostId(server?: Pick<BridgeServerPreset, 'relayHostId'> | null) {
  return server?.relayHostId?.trim() || '';
}

export function buildBridgeServerPresetIdentityId(
  targetHost: string,
  targetPort: number,
  relayHostId?: string | null,
) {
  const endpointKey = buildServerPresetId(targetHost, targetPort);
  const daemonHostId = relayHostId?.trim() || '';
  return daemonHostId ? `${endpointKey}::daemon:${daemonHostId}` : endpointKey;
}

export function describeBridgePresetIdentity(server: Pick<BridgeServerPreset, 'targetHost' | 'targetPort' | 'relayHostId'>) {
  const daemonHostId = resolveBridgePresetDaemonHostId(server);
  return {
    daemonHostId,
    bridgeLabel: `Bridge · ${server.targetHost}:${server.targetPort}`,
    daemonLabel: daemonHostId ? `Daemon · ${daemonHostId}` : '',
  };
}

function normalizeServerName(name: string, targetHost: string, daemonName?: string) {
  return BRIDGE_SERVER_NAME_NORMALIZE_CHIPS.run(
    BRIDGE_SERVER_NAME_NORMALIZE_TABLE,
    {
      name,
      targetHost,
      daemonName,
    },
  ).normalizedName;
}

function asString(value: unknown) {
  return typeof value === 'string' ? value : '';
}

function normalizeTraversalRelayClientSettings(input: unknown): TraversalRelayClientSettings | undefined {
return (!input || typeof input !== 'object') ? (() => {
    return undefined;
  })() : (() => {
const candidate = input as Partial<TraversalRelayClientSettings>;
const relayBaseUrl = asString(candidate.relayBaseUrl).trim();
const accessToken = asString(candidate.accessToken).trim();
const wsDevicesUrl = asString(candidate.wsDevicesUrl).trim();
const wsHostUrl = asString(candidate.wsHostUrl).trim();
const wsClientUrl = asString(candidate.wsClientUrl).trim();
return (!relayBaseUrl || !accessToken || !wsDevicesUrl || !wsHostUrl || !wsClientUrl) ? (() => {
    return undefined;
  })() : (() => {
return {
    relayBaseUrl,
    accessToken,
    userId: asString(candidate.userId).trim(),
    username: asString(candidate.username).trim(),
    deviceId: asString(candidate.deviceId).trim(),
    deviceName: asString(candidate.deviceName).trim(),
    platform: asString(candidate.platform).trim(),
    wsDevicesUrl,
    wsHostUrl,
    wsClientUrl,
    turnUrl: asString(candidate.turnUrl).trim(),
    turnUsername: asString(candidate.turnUsername),
    turnCredential: asString(candidate.turnCredential),
    updatedAt:
      typeof candidate.updatedAt === 'number' && Number.isFinite(candidate.updatedAt)
        ? candidate.updatedAt
        : Date.now(),
  };
})();
})();
}

export function sortBridgeServers(servers: BridgeServerPreset[]) {
  return [...servers].sort((a, b) => {
const aTs = isLikelyTailscaleHost(a.targetHost) ? 1 : 0;
const bTs = isLikelyTailscaleHost(b.targetHost) ? 1 : 0;
return (aTs !== bTs) ? (() => {
      return bTs - aTs;
    })() : (() => {
return a.name.localeCompare(b.name);
})();
});
}

export interface CanonicalizedBridgeServers {
  servers: BridgeServerPreset[];
  idAliases: Map<string, string>;
}

function canonicalBridgeServerAliases(servers: BridgeServerPreset[]) {
  const hostIdAliases = new Map<string, string>();
  const deviceIdAliases = new Map<string, string>();
  const serversByAuthToken = new Map<string, BridgeServerPreset[]>();
  const serversByRelayDeviceId = new Map<string, BridgeServerPreset[]>();

  for (const server of servers) {
    const authToken = server.authToken?.trim() || '';
    const relayDeviceId = server.relayDeviceId?.trim() || '';
    const relayHostId = resolveBridgePresetDaemonHostId(server);
    ((authToken && relayHostId) ? (() => {
      const existing = serversByAuthToken.get(authToken) || [];
      existing.push(server);
      serversByAuthToken.set(authToken, existing);
    })() : undefined);
    ((relayDeviceId && relayHostId) ? (() => {
      const existing = serversByRelayDeviceId.get(relayDeviceId) || [];
      existing.push(server);
      serversByRelayDeviceId.set(relayDeviceId, existing);
    })() : undefined);
  }

  __policyT1: for (const group of serversByAuthToken.values()) {
    const relayHostIds = [...new Set(group.map((server) => resolveBridgePresetDaemonHostId(server)))];
    for (let __policyOnce3 = (relayHostIds.length <= 1) ? 1 : 0; __policyOnce3-- > 0;) {
      continue __policyT1;
    }
    const deviceBackedHostIds = new Set(
      group
        .filter((server) => server.relayDeviceId?.trim())
        .map((server) => resolveBridgePresetDaemonHostId(server)),
    );
    for (let __policyOnce4 = (deviceBackedHostIds.size !== 1) ? 1 : 0; __policyOnce4-- > 0;) {
      continue __policyT1;
    }
    const canonicalHostId = [...deviceBackedHostIds][0]!;
    for (const relayHostId of relayHostIds) {
      ((relayHostId !== canonicalHostId) ? (() => {
        hostIdAliases.set(relayHostId, canonicalHostId);
      })() : undefined);
    }
  }

  __policyT2: for (const group of serversByRelayDeviceId.values()) {
    const relayHostIds = [...new Set(group.map((server) => resolveBridgePresetDaemonHostId(server)))];
    const relayDeviceId = group[0]!.relayDeviceId!.trim();
    for (let __policyOnce1 = (relayHostIds.length !== 1) ? 1 : 0; __policyOnce1-- > 0;) {
      const selfNamedHostIds = relayHostIds.filter((hostId) => hostId === relayDeviceId);
      ((selfNamedHostIds.length === 1) ? (() => {
        const canonicalHostId = selfNamedHostIds[0]!;
        for (const relayHostId of relayHostIds) {
          ((relayHostId !== canonicalHostId) ? (() => {
            hostIdAliases.set(relayHostId, canonicalHostId);
          })() : undefined);
        }
        deviceIdAliases.set(relayDeviceId, canonicalHostId);
      })() : undefined);
      continue __policyT2;
    }
    deviceIdAliases.set(relayDeviceId, relayHostIds[0]!);
  }

  return { hostIdAliases, deviceIdAliases };
}

export function canonicalizeBridgeServerPresets(servers: BridgeServerPreset[]): CanonicalizedBridgeServers {
  const { hostIdAliases, deviceIdAliases } = canonicalBridgeServerAliases(servers);
  const nextById = new Map<string, BridgeServerPreset>();
  const scoreById = new Map<string, number>();
  const idAliases = new Map<string, string>();
  const aliasEntries: Array<{
    sourceId: string;
    canonicalHostId: string;
    authToken: string;
    relayDeviceId: string;
    targetHost: string;
    targetPort: number;
  }> = [];

  __policyT3: for (const server of servers) {
    const relayDeviceId = server.relayDeviceId?.trim() || '';
    const currentHostId = resolveBridgePresetDaemonHostId(server);
    const aliasCanonicalHostId = (
      hostIdAliases.get(currentHostId)
      || (relayDeviceId ? deviceIdAliases.get(relayDeviceId) : '')
      || ''
    ).trim();
    for (let __policyOnce7 = (aliasCanonicalHostId && aliasCanonicalHostId !== currentHostId) ? 1 : 0; __policyOnce7-- > 0;) {
      aliasEntries.push({
        sourceId: server.id,
        canonicalHostId: aliasCanonicalHostId,
        authToken: server.authToken?.trim() || '',
        relayDeviceId,
        targetHost: server.targetHost,
        targetPort: server.targetPort,
      });
      continue __policyT3;
    }
    const canonicalHostId = (
      aliasCanonicalHostId
      || currentHostId
    ).trim();
    const canonicalized = canonicalHostId && canonicalHostId !== currentHostId
      ? {
          ...server,
          relayHostId: canonicalHostId,
          id: buildBridgeServerPresetIdentityId(server.targetHost, server.targetPort, canonicalHostId),
        }
      : server;
    const entityKey = canonicalHostId
      ? `daemon:${canonicalHostId}`
      : canonicalized.id;
    const existing = nextById.get(entityKey);
    const scoreDecision = BRIDGE_SERVER_CANONICAL_SCORE_CHIPS.run(
      BRIDGE_SERVER_CANONICAL_SCORE_TABLE,
      {
        serverName: server.name,
        relayHostId: currentHostId,
        relayDeviceId,
        relayDeviceName: server.relayDeviceName,
        existingScore: existing ? (scoreById.get(entityKey) ?? 0) : null,
      },
    );
    ((scoreDecision.shouldStoreCandidate) ? (() => {
      nextById.set(entityKey, canonicalized);
      scoreById.set(entityKey, scoreDecision.score);
    })() : undefined);
    idAliases.set(server.id, nextById.get(entityKey)!.id);
  }

  for (const entry of aliasEntries) {
    const canonicalServers = [...nextById.values()].filter((server) => (
      resolveBridgePresetDaemonHostId(server) === entry.canonicalHostId
      && (!entry.authToken || server.authToken?.trim() === entry.authToken)
    ));
    const preferred = canonicalServers.find((server) => (
      entry.relayDeviceId
      && server.relayDeviceId?.trim() === entry.relayDeviceId
    ));
    idAliases.set(
      entry.sourceId,
      (preferred || canonicalServers[0])?.id
        || buildBridgeServerPresetIdentityId(entry.targetHost, entry.targetPort, entry.canonicalHostId),
    );
  }

  return {
    servers: sortBridgeServers([...nextById.values()]),
    idAliases,
  };
}

export function upsertBridgeServer(
  settings: BridgeSettings,
  input: {
    name?: string;
    targetHost: string;
    targetPort: number;
    authToken?: string;
    relayHostId?: string;
    relayDeviceId?: string;
    relayDeviceName?: string;
  },
): BridgeSettings {
const rawTargetHost = input.targetHost.trim();
const targetPort = resolveEffectiveBridgePort({
    bridgeHost: rawTargetHost,
    bridgePort: input.targetPort || DEFAULT_BRIDGE_PORT,
  });
const targetHost = resolveNormalizedBridgeHost({
    bridgeHost: rawTargetHost,
    bridgePort: targetPort,
  });
const authToken = input.authToken?.trim() || '';
return (!targetHost) ? (() => {
    return settings;
  })() : (() => {
const relayHostId = input.relayHostId?.trim() || undefined;
const relayDeviceId = input.relayDeviceId?.trim() || undefined;
const existing = settings.servers.find((server) => (
    (relayHostId && server.relayHostId?.trim() === relayHostId)
    || (relayDeviceId && server.relayDeviceId?.trim() === relayDeviceId)
  ));
const id = existing?.id || buildBridgeServerPresetIdentityId(targetHost, targetPort, relayHostId);
const preset: BridgeServerPreset = {
    id,
    name: normalizeServerName(
      input.name || existing?.name || '',
      targetHost,
      input.relayDeviceName || existing?.relayDeviceName,
    ),
    targetHost,
    targetPort,
    authToken,
    relayHostId,
    relayDeviceId,
    relayDeviceName: input.relayDeviceName?.trim() || undefined,
  };
const canonicalized = canonicalizeBridgeServerPresets(
    existing
      ? settings.servers.map((server) => (server.id === id ? { ...server, ...preset } : server))
      : [...settings.servers, preset],
  );
const servers = canonicalized.servers;
const canonicalDefaultServerId = settings.defaultServerId
    ? canonicalized.idAliases.get(settings.defaultServerId) || settings.defaultServerId
    : id;
return {
    ...settings,
    targetHost,
    targetPort,
    targetAuthToken: authToken,
    servers,
    defaultServerId: canonicalDefaultServerId,
  };
})();
}

export function setDefaultBridgeServer(settings: BridgeSettings, serverId: string): BridgeSettings {
const server = settings.servers.find((item) => item.id === serverId);
return (!server) ? (() => {
    return settings;
  })() : (() => {
return {
    ...settings,
    defaultServerId: server.id,
    targetHost: server.targetHost,
    targetPort: server.targetPort,
    targetAuthToken: server.authToken || '',
  };
})();
}

export function getDefaultBridgeServer(settings: BridgeSettings) {
  return settings.servers.find((server) => server.id === settings.defaultServerId);
}

function normalizeNameList(names: unknown): string[] {
return (!Array.isArray(names)) ? (() => {
    return [];
  })() : (() => {
const seen = new Set<string>();
const normalized: string[] = [];
__policyT4: for (const raw of names) {
    for (let __policyOnce9 = (typeof raw !== 'string') ? 1 : 0; __policyOnce9-- > 0;) {
      continue __policyT4;
    }
    const name = raw.trim();
    for (let __policyOnce10 = (!name || seen.has(name)) ? 1 : 0; __policyOnce10-- > 0;) {
      continue __policyT4;
    }
    seen.add(name);
    normalized.push(name);
  }
return normalized;
})();
}

function normalizeSessionDrawerFilterSettings(value: unknown): SessionDrawerFilterSettings | undefined {
const isObjectValue = Boolean(value && typeof value === 'object');
const candidate = isObjectValue
    ? (value as { mode?: unknown; hiddenSessionNames?: unknown })
    : undefined;
const decision = BRIDGE_DRAWER_FILTER_MODE_CHIPS.run(
    BRIDGE_DRAWER_FILTER_MODE_TABLE,
    {
      isObjectValue,
      rawMode: typeof candidate?.mode === 'string' ? candidate.mode : undefined,
    },
  );
return (!decision.includeFilter) ? (() => {
    return undefined;
  })() : (() => {
return {
    version: 2,
    mode: decision.resolvedMode,
    hiddenSessionNames: normalizeNameList(candidate?.hiddenSessionNames),
  };
})();
}

export function normalizeBridgeSettings(input: unknown): BridgeSettings {
return (!input || typeof input !== 'object') ? (() => {
    return DEFAULT_BRIDGE_SETTINGS;
  })() : (() => {
const candidate = input as Partial<BridgeSettings>;
const servers: BridgeServerPreset[] = [];
for (let __policyOnce2 = (Array.isArray(candidate.servers)) ? 1 : 0; __policyOnce2-- > 0;) {
    __policyT5: for (const item of candidate.servers!) {
      for (let __policyOnce11 = (!item || typeof item !== 'object') ? 1 : 0; __policyOnce11-- > 0;) {
        continue __policyT5;
      }

      const server = item as Partial<BridgeServerPreset>;
      const rawTargetHost = typeof server.targetHost === 'string' ? server.targetHost.trim() : '';
      const relayHostId = typeof server.relayHostId === 'string' ? server.relayHostId.trim() || undefined : undefined;
      const targetPort =
        typeof server.targetPort === 'number' && Number.isFinite(server.targetPort)
          ? resolveEffectiveBridgePort({
              bridgeHost: rawTargetHost,
              bridgePort: server.targetPort,
            })
          : DEFAULT_BRIDGE_SETTINGS.targetPort;
      const targetHost = resolveNormalizedBridgeHost({
        bridgeHost: rawTargetHost,
        bridgePort: targetPort,
      });
      for (let __policyOnce12 = (!targetHost) ? 1 : 0; __policyOnce12-- > 0;) {
        continue __policyT5;
      }

      servers.push({
        id:
          typeof server.id === 'string' && server.id.trim()
            ? (
              server.id.trim() === buildServerPresetId(targetHost, targetPort)
                ? buildBridgeServerPresetIdentityId(targetHost, targetPort, relayHostId)
                : server.id.trim()
            )
            : buildBridgeServerPresetIdentityId(targetHost, targetPort, relayHostId),
        name: typeof server.name === 'string' && server.name.trim() ? server.name : targetHost,
        targetHost,
        targetPort,
        authToken: typeof server.authToken === 'string' ? server.authToken : undefined,
        relayHostId,
        relayDeviceId: typeof server.relayDeviceId === 'string' ? server.relayDeviceId.trim() || undefined : undefined,
        relayDeviceName: typeof server.relayDeviceName === 'string' ? server.relayDeviceName.trim() || undefined : undefined,
      });
    }
  }
const rawTargetHost =
    typeof candidate.targetHost === 'string' ? candidate.targetHost.trim() : DEFAULT_BRIDGE_SETTINGS.targetHost;
const targetPort =
    typeof candidate.targetPort === 'number' && Number.isFinite(candidate.targetPort)
      ? resolveEffectiveBridgePort({
          bridgeHost: rawTargetHost,
          bridgePort: candidate.targetPort,
        })
      : DEFAULT_BRIDGE_SETTINGS.targetPort;
const targetHost = resolveNormalizedBridgeHost({
    bridgeHost: rawTargetHost,
    bridgePort: targetPort,
  });
const targetAuthToken =
    typeof candidate.targetAuthToken === 'string'
      ? candidate.targetAuthToken
      : DEFAULT_BRIDGE_SETTINGS.targetAuthToken;
const terminalCacheLines =
    typeof candidate.terminalCacheLines === 'number' && Number.isFinite(candidate.terminalCacheLines)
      ? Math.max(MIN_TERMINAL_CACHE_LINES, Math.floor(candidate.terminalCacheLines))
      : DEFAULT_TERMINAL_CACHE_LINES;
const signalUrl =
    typeof candidate.signalUrl === 'string'
      ? candidate.signalUrl.trim()
      : DEFAULT_BRIDGE_SETTINGS.signalUrl;
const turnServerUrl =
    typeof candidate.turnServerUrl === 'string'
      ? candidate.turnServerUrl.trim()
      : DEFAULT_BRIDGE_SETTINGS.turnServerUrl;
const turnUsername =
    typeof candidate.turnUsername === 'string'
      ? candidate.turnUsername
      : DEFAULT_BRIDGE_SETTINGS.turnUsername;
const turnCredential =
    typeof candidate.turnCredential === 'string'
      ? candidate.turnCredential
      : DEFAULT_BRIDGE_SETTINGS.turnCredential;
const transportMode =
    candidate.transportMode === 'websocket' || candidate.transportMode === 'webrtc'
      ? candidate.transportMode
      : DEFAULT_BRIDGE_SETTINGS.transportMode;
const terminalThemeId = normalizeTerminalThemeId(candidate.terminalThemeId);
const terminalShellSkin: TerminalShellSkin =
    candidate.terminalShellSkin === 'auto'
      || candidate.terminalShellSkin === 'light'
      || candidate.terminalShellSkin === 'blue'
      || candidate.terminalShellSkin === 'black'
      ? candidate.terminalShellSkin
      : 'auto';
const terminalFontSize: TerminalFontSize =
    candidate.terminalFontSize === 'small'
      || candidate.terminalFontSize === 'medium'
      || candidate.terminalFontSize === 'large'
      || candidate.terminalFontSize === 'minimum'
      ? candidate.terminalFontSize as TerminalFontSize
      : DEFAULT_BRIDGE_SETTINGS.terminalFontSize || 'minimum';
const terminalWidthMode: TerminalWidthMode =
    candidate.terminalWidthMode === 'mirror-fixed' ? 'mirror-fixed' : 'adaptive-phone';
const terminalSessionGroupLayoutMode: TerminalSessionGroupLayoutMode =
    candidate.terminalSessionGroupLayoutMode === 'horizontal' || candidate.terminalSessionGroupLayoutMode === 'vertical'
      ? candidate.terminalSessionGroupLayoutMode
      : 'auto';
const traversalPathPriority = Array.isArray(candidate.traversalPathPriority)
    ? candidate.traversalPathPriority.filter((item): item is NonNullable<BridgeSettings['traversalPathPriority']>[number] => (
      item === 'lan'
      || item === 'rtc-direct'
      || item === 'tailscale'
      || item === 'ipv6'
      || item === 'ipv4'
      || item === 'rtc-relay'
    ))
    : undefined;
const canonicalizedServers = canonicalizeBridgeServerPresets(servers);
const canonicalServers = canonicalizedServers.servers;
const mergedServers =
    targetHost && canonicalServers.every((server) => server.targetHost !== targetHost || server.targetPort !== targetPort)
      ? sortBridgeServers([
          ...canonicalServers,
          {
            id: buildBridgeServerPresetIdentityId(targetHost, targetPort),
            name: targetHost,
            targetHost,
            targetPort,
            authToken: targetAuthToken || '',
          },
        ])
      : canonicalServers;
const rawDefaultServerId =
    typeof candidate.defaultServerId === 'string'
      ? candidate.defaultServerId.trim()
      : '';
const aliasDefaultServerId = rawDefaultServerId
    ? canonicalizedServers.idAliases.get(rawDefaultServerId)
    : undefined;
const matchingLegacyServers = rawDefaultServerId
    ? mergedServers.filter(
        (server) =>
          buildServerPresetId(server.targetHost, server.targetPort)
          === rawDefaultServerId,
      )
    : [];
const activeEndpointServerId = mergedServers.find(
    (server) =>
      server.targetHost === targetHost && server.targetPort === targetPort,
  )?.id;
const resolvedDefaultServerId = BRIDGE_DEFAULT_SERVER_RESOLVE_CHIPS.run(
    BRIDGE_DEFAULT_SERVER_RESOLVE_TABLE,
    {
      rawDefaultServerId,
      aliasServerId: aliasDefaultServerId,
      aliasPresentInMerged: Boolean(
        aliasDefaultServerId
          && mergedServers.some((server) => server.id === aliasDefaultServerId),
      ),
      directPresentInMerged: Boolean(
        rawDefaultServerId
          && mergedServers.some((server) => server.id === rawDefaultServerId),
      ),
      legacyEndpointMatchCount: matchingLegacyServers.length,
      firstLegacyMatchedServerId: matchingLegacyServers[0]?.id,
      activeEndpointServerId,
    },
  ).defaultServerId;
const sessionDrawerFilter = normalizeSessionDrawerFilterSettings(
    (candidate as { sessionDrawerFilter?: unknown }).sessionDrawerFilter,
  );
const rawMonitor = (candidate as { monitorSettings?: unknown }).monitorSettings;
const monitorSettings: MonitorSettings | undefined =
    rawMonitor && typeof rawMonitor === 'object'
      ? {
          rccHealthUrl:
            typeof (rawMonitor as Record<string, unknown>).rccHealthUrl === 'string'
              ? ((rawMonitor as Record<string, unknown>).rccHealthUrl as string).trim() || undefined
              : undefined,
          routerNodes: Array.isArray((rawMonitor as Record<string, unknown>).routerNodes)
            ? ((rawMonitor as Record<string, unknown>).routerNodes as MonitorEndpointNode[])
            : undefined,
          vpsNodes: Array.isArray((rawMonitor as Record<string, unknown>).vpsNodes)
            ? ((rawMonitor as Record<string, unknown>).vpsNodes as MonitorEndpointNode[])
            : undefined,
          enableCrossModuleAlertBadge:
            typeof (rawMonitor as Record<string, unknown>).enableCrossModuleAlertBadge === 'boolean'
              ? ((rawMonitor as Record<string, unknown>).enableCrossModuleAlertBadge as boolean)
              : true,
          pollIntervalSec:
            (rawMonitor as Record<string, unknown>).pollIntervalSec === 0 ||
            (rawMonitor as Record<string, unknown>).pollIntervalSec === 5 ||
            (rawMonitor as Record<string, unknown>).pollIntervalSec === 15 ||
            (rawMonitor as Record<string, unknown>).pollIntervalSec === 30
              ? ((rawMonitor as Record<string, unknown>).pollIntervalSec as 0 | 5 | 15 | 30)
              : 15,
        }
      : undefined;
return {
    targetHost,
    targetPort,
    targetAuthToken,
    signalUrl,
    turnServerUrl,
    turnUsername,
    turnCredential,
    transportMode,
    terminalCacheLines,
    terminalThemeId,
    terminalShellSkin,
    raisedControls: candidate.raisedControls === true,
    terminalFontSize,
    terminalWidthMode,
    terminalSessionGroupLayoutMode,
    shortcutSmartSort: typeof (candidate as any).shortcutSmartSort === 'boolean' ? (candidate as any).shortcutSmartSort : DEFAULT_BRIDGE_SETTINGS.shortcutSmartSort,
    servers: mergedServers,
    defaultServerId: resolvedDefaultServerId,
    traversalRelay: normalizeTraversalRelayClientSettings((candidate as { traversalRelay?: unknown }).traversalRelay),
    traversalPathPriority,
    ...(sessionDrawerFilter ? { sessionDrawerFilter } : {}),
    ...(monitorSettings ? { monitorSettings } : {}),
  };
})();
}
