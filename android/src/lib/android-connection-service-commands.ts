/**
 * Typed control-plane commands accepted by AndroidConnectionService.
 *
 * These are service IPC values, never terminal business payload or wire frame
 * metadata. The UI may change connection behavior only through these commands.
 */

export const ANDROID_CONNECTION_ROUTE_PATHS = [
  'lan',
  'tailscale',
  'ipv4',
  'ipv6',
  'rtc-direct',
  'rtc-relay',
] as const;

export type AndroidConnectionServiceRoutePath = (typeof ANDROID_CONNECTION_ROUTE_PATHS)[number];

const ANDROID_CONNECTION_ROUTE_PATH_SET: ReadonlySet<string> = new Set(ANDROID_CONNECTION_ROUTE_PATHS);

export interface AndroidConnectionServiceManualRoutePolicy {
  mode: 'manual';
  path: AndroidConnectionServiceRoutePath;
}

export interface AndroidConnectionServiceAutoRoutePolicy {
  mode: 'auto';
}

export type AndroidConnectionServiceRoutePolicy =
  | AndroidConnectionServiceManualRoutePolicy
  | AndroidConnectionServiceAutoRoutePolicy;

export interface AndroidConnectionServiceTarget {
  targetKey: string;
  bridgeHost: string;
  bridgePort: number;
  lanHost?: string;
  lanHosts?: string[];
  authToken?: string;
  daemonHostId?: string;
  relayHostId?: string;
  tailscaleHost?: string;
  ipv6Host?: string;
  ipv4Host?: string;
  signalUrl?: string;
  signalToken?: string;
  signalUrlFromRelay?: boolean;
  relayDeviceId?: string;
  turnUrl?: string;
  turnUsername?: string;
  turnCredential?: string;
}

const TARGET_OPTIONAL_STRING_KEYS = [
  'lanHost',
  'authToken',
  'daemonHostId',
  'relayHostId',
  'tailscaleHost',
  'ipv6Host',
  'ipv4Host',
  'signalUrl',
  'signalToken',
  'relayDeviceId',
  'turnUrl',
  'turnUsername',
  'turnCredential',
] as const;

export function matchesAndroidConnectionServiceTargetRoute(
  bound: AndroidConnectionServiceTarget | null,
  requested: AndroidConnectionServiceTarget,
): boolean {
if ((!bound)) return false;
function routeEntries(target: AndroidConnectionServiceTarget) {
    const lanHosts = [...new Set(target.lanHosts?.map((host) => host.trim()).filter(Boolean) ?? [])];
    return Object.entries({
      ...target,
      targetKey: target.targetKey.trim(),
      bridgeHost: target.bridgeHost.trim(),
      lanHosts: lanHosts.length ? lanHosts : undefined,
    })
      .filter(([, value]) => value != null && value !== false
        && (typeof value !== 'string' || value.trim().length > 0))
      .sort(([left], [right]) => left.localeCompare(right));
  }
return JSON.stringify(routeEntries(bound)) === JSON.stringify(routeEntries(requested));
}

export type AndroidConnectionCommand =
  | {
      type: 'set-manual-route-policy';
      policy: AndroidConnectionServiceRoutePolicy;
    }
  | {
      type: 'bind-target';
      target: AndroidConnectionServiceTarget;
    }
  | {
      type: 'release-target';
      targetKey: string;
      reason: string;
    }
  | {
      type: 'open-channel';
      targetKey: string;
      channelId: string;
      sessionName: string;
      options?: Record<string, unknown>;
    }
  | {
      type: 'channel-message';
      targetKey: string;
      channelId: string;
      message: Record<string, unknown>;
    }
  | {
      type: 'channel-binary';
      targetKey: string;
      channelId: string;
      dataBase64: string;
    }
  | {
      type: 'close-channel';
      targetKey: string;
      channelId: string;
      reason: string;
    }
  | {
      type: 'pulse-session-notification';
      targetKey: string;
      channelId: string;
    }
  | {
      type: 'target-message';
      targetKey: string;
      requestId?: string;
      message: Record<string, unknown>;
    }
  | {
      type: 'recover-target';
      targetKey: string;
      reason: string;
      forceReset?: boolean;
    };

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function parseRoutePolicy(value: unknown): AndroidConnectionServiceRoutePolicy {
if ((!isRecord(value))) throw new Error('invalid Android connection service route policy');
if ((value.mode === 'auto')) return { mode: 'auto' };
if ((value.mode === 'manual' && typeof value.path === 'string' && ANDROID_CONNECTION_ROUTE_PATH_SET.has(value.path))) return { mode: 'manual', path: value.path as AndroidConnectionServiceRoutePath };
throw new Error('invalid Android connection service route policy');
}

function parseTarget(value: unknown): AndroidConnectionServiceTarget {
if ((!isRecord(value) || !isNonEmptyString(value.targetKey) || !isNonEmptyString(value.bridgeHost))) throw new Error('invalid Android connection service target');
const bridgePort = value.bridgePort;
if ((!isFiniteNumber(bridgePort) || bridgePort <= 0 || bridgePort > 65535 || !Number.isInteger(bridgePort))) throw new Error('invalid Android connection service target port');
const lanHosts = Array.isArray(value.lanHosts)
    ? [...new Set(
        value.lanHosts
          .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
          .map((item) => item.trim()),
      )]
    : [];
const target: AndroidConnectionServiceTarget = {
    targetKey: value.targetKey.trim(),
    bridgeHost: value.bridgeHost.trim(),
    bridgePort,
    ...(lanHosts.length > 0 ? { lanHosts } : {}),
    ...(value.signalUrlFromRelay === true ? { signalUrlFromRelay: true } : {}),
  };
for (const key of TARGET_OPTIONAL_STRING_KEYS) {
    const raw = value[key];
        if ((typeof raw === 'string' && raw.trim().length > 0)) target[key] = raw.trim();
  }
return target;
}

type AndroidConnectionCommandParserTable = {
  readonly [K in AndroidConnectionCommand['type']]: (
    value: Record<string, unknown>,
  ) => Extract<AndroidConnectionCommand, { type: K }>;
};

const ANDROID_CONNECTION_COMMAND_PARSER_TABLE: AndroidConnectionCommandParserTable = {
  'set-manual-route-policy': (value) => ({
    type: 'set-manual-route-policy',
    policy: parseRoutePolicy(value.policy),
  }),
  'bind-target': (value) => ({
    type: 'bind-target',
    target: parseTarget(value.target),
  }),
  'release-target': (value) => {
if ((!isNonEmptyString(value.targetKey) || !isNonEmptyString(value.reason))) throw new Error('invalid Android connection service release target');
return {
      type: 'release-target',
      targetKey: value.targetKey.trim(),
      reason: value.reason.trim(),
    };
},
  'open-channel': (value) => {
if ((!isNonEmptyString(value.targetKey) || !isNonEmptyString(value.channelId) || !isNonEmptyString(value.sessionName))) throw new Error('invalid Android connection service channel open command');
return {
      type: 'open-channel',
      targetKey: value.targetKey.trim(),
      channelId: value.channelId.trim(),
      sessionName: value.sessionName.trim(),
      ...(isRecord(value.options) ? { options: value.options } : {}),
    };
},
  'channel-message': (value) => {
if ((!isNonEmptyString(value.targetKey) || !isNonEmptyString(value.channelId) || !isRecord(value.message))) throw new Error('invalid Android connection service channel message command');
return {
      type: 'channel-message',
      targetKey: value.targetKey.trim(),
      channelId: value.channelId.trim(),
      message: value.message,
    };
},
  'channel-binary': (value) => {
if ((!isNonEmptyString(value.targetKey) || !isNonEmptyString(value.channelId) || !isNonEmptyString(value.dataBase64))) throw new Error('invalid Android connection service channel binary command');
return {
      type: 'channel-binary',
      targetKey: value.targetKey.trim(),
      channelId: value.channelId.trim(),
      dataBase64: value.dataBase64,
    };
},
  'close-channel': (value) => {
if ((!isNonEmptyString(value.targetKey) || !isNonEmptyString(value.channelId) || !isNonEmptyString(value.reason))) throw new Error('invalid Android connection service channel close command');
return {
      type: 'close-channel',
      targetKey: value.targetKey.trim(),
      channelId: value.channelId.trim(),
      reason: value.reason.trim(),
    };
},
  'pulse-session-notification': (value) => {
if ((!isNonEmptyString(value.targetKey) || !isNonEmptyString(value.channelId))) throw new Error('invalid Android connection service notification pulse command');
return {
      type: 'pulse-session-notification',
      targetKey: value.targetKey.trim(),
      channelId: value.channelId.trim(),
    };
},
  'target-message': (value) => {
if ((!isNonEmptyString(value.targetKey) || !isRecord(value.message))) throw new Error('invalid Android connection service target message command');
return {
      type: 'target-message',
      targetKey: value.targetKey.trim(),
      ...(isNonEmptyString(value.requestId) ? { requestId: value.requestId.trim() } : {}),
      message: value.message,
    };
},
  'recover-target': (value) => {
if ((!isNonEmptyString(value.targetKey))) throw new Error('invalid Android connection service recover target command');
return {
      type: 'recover-target',
      targetKey: value.targetKey.trim(),
      reason: isNonEmptyString(value.reason) ? value.reason.trim() : 'ui-recover',
      forceReset: value.forceReset === true,
    };
},
};

export function parseAndroidConnectionCommand(value: unknown): AndroidConnectionCommand {
if ((!isRecord(value))) throw new Error('invalid Android connection service command');
const commandType = value.type;
if ((typeof commandType !== 'string' || !Object.hasOwn(ANDROID_CONNECTION_COMMAND_PARSER_TABLE, commandType))) throw new Error(`unsupported Android connection service command: ${String(commandType)}`);
return ANDROID_CONNECTION_COMMAND_PARSER_TABLE[commandType as AndroidConnectionCommand['type']](value);
}
