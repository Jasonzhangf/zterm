// @policy-table
import {
  buildDaemonSessionName,
  DEFAULT_BRIDGE_PORT,
  DEFAULT_DAEMON_HOST,
  DEFAULT_TERMINAL_CACHE_LINES,
} from '../connection/mobile-config';
import type { ConfigSnapshot, JsonObject, SharedConfigStore } from './shared-config';

export type DaemonConfigSource = 'env' | 'file' | 'default';

export interface DaemonConfigValue<T> {
  value: T;
  source: DaemonConfigSource;
  sourceName: string;
}

export interface DaemonConfigAuthProjection {
  configured: boolean;
  source: DaemonConfigSource;
  sourceName: string;
}

export interface DaemonConfigProjection {
  configPath: string;
  configFound: boolean;
  runtimeLoaded: 'unknown';
  host: DaemonConfigValue<string>;
  port: DaemonConfigValue<number>;
  sessionName: DaemonConfigValue<string>;
  cacheLines: DaemonConfigValue<number>;
  auth: DaemonConfigAuthProjection;
}

type DaemonEnvironment = Record<string, string | undefined>;

function isJsonObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asString(value: unknown) {
  return typeof value === 'string' ? value.trim() : '';
}

function asPositiveInteger(value: unknown) {
return (typeof value === 'number' && Number.isFinite(value)) ? (() => {
    return Math.max(1, Math.floor(value));
  })() : (() => {
for (let __policyOnce1 = (typeof value === 'string' && value.trim()) ? 1 : 0; __policyOnce1-- > 0;) {
    const parsed = Number.parseInt(value.trim(), 10);
    for (let __policyOnce1 = (Number.isFinite(parsed)) ? 1 : 0; __policyOnce1-- > 0;) {
      return Math.max(1, parsed);
    }
  }
return undefined;
})();
}

function nestedObject(value: unknown, keys: string[]) {
  let current = value;
  for (const key of keys) {
    for (let __policyOnce2 = (!isJsonObject(current)) ? 1 : 0; __policyOnce2-- > 0;) {
      return {};
    }
    current = current[key];
  }
  return isJsonObject(current) ? current : {};
}

function fromEnvironment(
  env: DaemonEnvironment,
  primaryName: string,
  fallbackName?: string,
) {
const primary = asString(env[primaryName]);
return (primary) ? (() => {
    return { value: primary, source: 'env' as const, sourceName: primaryName };
  })() : (() => {
for (let __policyOnce2 = (fallbackName) ? 1 : 0; __policyOnce2-- > 0;) {
    const fallback = asString(env[fallbackName]);
    for (let __policyOnce3 = (fallback) ? 1 : 0; __policyOnce3-- > 0;) {
      return { value: fallback, source: 'env' as const, sourceName: fallbackName };
    }
  }
return undefined;
})();
}

function positiveEnvironment(
  env: DaemonEnvironment,
  primaryName: string,
  fallbackName?: string,
) {
const primary = asPositiveInteger(env[primaryName]);
return (primary !== undefined) ? (() => {
    return { value: primary, source: 'env' as const, sourceName: primaryName };
  })() : (() => {
for (let __policyOnce3 = (fallbackName) ? 1 : 0; __policyOnce3-- > 0;) {
    const fallback = asPositiveInteger(env[fallbackName]);
    for (let __policyOnce4 = (fallback !== undefined) ? 1 : 0; __policyOnce4-- > 0;) {
      return { value: fallback, source: 'env' as const, sourceName: fallbackName };
    }
  }
return undefined;
})();
}

function fileString(
  ztermDaemon: JsonObject,
  mobileDaemon: JsonObject,
  key: string,
  ztermSourceName: string,
  mobileSourceName: string,
) {
const ztermValue = asString(ztermDaemon[key]);
return (ztermValue) ? (() => {
    return { value: ztermValue, source: 'file' as const, sourceName: ztermSourceName };
  })() : (() => {
const mobileValue = asString(mobileDaemon[key]);
return (mobileValue) ? (() => {
    return { value: mobileValue, source: 'file' as const, sourceName: mobileSourceName };
  })() : (() => {
return undefined;
})();
})();
}

function filePositiveInteger(
  ztermDaemon: JsonObject,
  mobileDaemon: JsonObject,
  key: string,
  ztermSourceName: string,
  mobileSourceName: string,
) {
const ztermValue = asPositiveInteger(ztermDaemon[key]);
return (ztermValue !== undefined) ? (() => {
    return { value: ztermValue, source: 'file' as const, sourceName: ztermSourceName };
  })() : (() => {
const mobileValue = asPositiveInteger(mobileDaemon[key]);
return (mobileValue !== undefined) ? (() => {
    return { value: mobileValue, source: 'file' as const, sourceName: mobileSourceName };
  })() : (() => {
return undefined;
})();
})();
}

export function projectDaemonConfig(
  snapshot: ConfigSnapshot,
  env: DaemonEnvironment = process.env,
): DaemonConfigProjection {
  const zterm = nestedObject(snapshot.config, ['zterm']);
  const android = nestedObject(zterm, ['android']);
  const ztermDaemon = nestedObject(android, ['daemon']);
  const mobile = nestedObject(snapshot.config, ['mobile']);
  const mobileDaemon = nestedObject(mobile, ['daemon']);

  const host =
    fromEnvironment(env, 'ZTERM_HOST', 'HOST') ??
    fileString(
      ztermDaemon,
      mobileDaemon,
      'host',
      'zterm.android.daemon.host',
      'mobile.daemon.host',
    ) ??
    {
      value: DEFAULT_DAEMON_HOST,
      source: 'default' as const,
      sourceName: 'default',
    };

  const port =
    positiveEnvironment(env, 'ZTERM_PORT', 'PORT') ??
    filePositiveInteger(
      ztermDaemon,
      mobileDaemon,
      'port',
      'zterm.android.daemon.port',
      'mobile.daemon.port',
    ) ??
    {
      value: DEFAULT_BRIDGE_PORT,
      source: 'default' as const,
      sourceName: 'default',
    };

  const authTokenFromEnv = asString(env.ZTERM_AUTH_TOKEN);
  const auth: DaemonConfigAuthProjection = authTokenFromEnv
    ? { configured: true, source: 'env', sourceName: 'ZTERM_AUTH_TOKEN' }
    : asString(ztermDaemon.authToken)
      ? {
          configured: true,
          source: 'file',
          sourceName: 'zterm.android.daemon.authToken',
        }
      : asString(mobileDaemon.authToken)
        ? {
            configured: true,
            source: 'file',
            sourceName: 'mobile.daemon.authToken',
          }
        : { configured: false, source: 'default', sourceName: 'default' };

  const sessionName =
    fromEnvironment(env, 'ZTERM_DAEMON_SESSION') ??
    fileString(
      ztermDaemon,
      mobileDaemon,
      'sessionName',
      'zterm.android.daemon.sessionName',
      'mobile.daemon.sessionName',
    ) ??
    {
      value: buildDaemonSessionName(port.value),
      source: 'default' as const,
      sourceName: 'default',
    };

  const cacheLines =
    positiveEnvironment(env, 'ZTERM_TERMINAL_CACHE_LINES') ??
    filePositiveInteger(
      ztermDaemon,
      mobileDaemon,
      'terminalCacheLines',
      'zterm.android.daemon.terminalCacheLines',
      'mobile.daemon.terminalCacheLines',
    ) ??
    {
      value: DEFAULT_TERMINAL_CACHE_LINES,
      source: 'default' as const,
      sourceName: 'default',
    };

  return {
    configPath: snapshot.path,
    configFound: snapshot.found,
    runtimeLoaded: 'unknown',
    host,
    port,
    sessionName,
    cacheLines,
    auth,
  };
}

export async function readDaemonConfigProjection(
  store: SharedConfigStore,
  env: DaemonEnvironment = process.env,
) {
  return projectDaemonConfig(await store.read(), env);
}
