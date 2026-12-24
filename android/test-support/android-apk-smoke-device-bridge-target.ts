// @policy-table
import { normalizeBridgeSettings, type BridgeSettings } from '../src/lib/bridge-settings';

export interface ApkSmokeBridgeDebugTarget {
  source: 'active-open-tab' | 'open-tab' | 'bridge-settings-target' | 'bridge-settings-server' | 'host';
  bridgeHost: string;
  bridgePort: number;
  authToken?: string;
  sessionId?: string;
  sessionName?: string;
  daemonHostId?: string;
}

function asString(value: unknown) {
  return typeof value === 'string' ? value.trim() : '';
}

function asNumber(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) ? value : Number.NaN;
}

function asRecord(value: unknown) {
  return value && typeof value === 'object' ? value as Record<string, unknown> : null;
}

function normalizeFragmentedSessionId(value: string) {
const normalized = value.trim();
return (!normalized) ? (() => {
    return '';
  })() : (normalized.startsWith('session-')) ? (() => {
    return /^session-[A-Za-z0-9_-]+$/u.test(normalized)
      ? normalized
      : '';
  })() : (() => {
const clean = normalized
    .replace(/^[A-Za-z]-((?:\d{10,})-[A-Za-z0-9]+)$/u, '$1')
    .replace(/^((?:\d{10,})-[A-Za-z0-9]+)$/u, '$1');
return (/^(?:\d{10,})-[A-Za-z0-9]+$/u.test(clean)) ? (() => {
    return `session-${clean}`;
  })() : (() => {
return '';
})();
})();
}

function normalizeFragmentedWindow(window: string) {
  return window.replace(/\s+/g, '');
}

function extractIpv4Value(window: string, key: string) {
  const match = window.match(new RegExp(`(?:${key})[^0-9]{0,12}(\\d{1,3}(?:\\.\\d{1,3}){3})`, 'iu'));
  return match?.[1]?.trim() || '';
}

function extractPortValue(window: string, key: string) {
const match = window.match(new RegExp(`(?:${key})[^0-9]{0,12}(\\d{2,5})`, 'iu'));
return (!match) ? (() => {
    return Number.NaN;
  })() : (() => {
const raw = match[1] || '';
return (raw.startsWith('3333')) ? (() => {
    return 3333;
  })() : (() => {
return Number.parseInt(raw, 10);
})();
})();
}

function extractDelimitedFragment(window: string, key: string, stopTokens: string[]) {
const startMatch = window.match(new RegExp(`(?:${key})[^A-Za-z0-9]{0,12}`, 'iu'));
return (!startMatch || startMatch.index === undefined) ? (() => {
    return '';
  })() : (() => {
const startIndex = startMatch.index + startMatch[0].length;
const tail = window.slice(startIndex);
let endIndex = tail.length;
for (const stopToken of stopTokens) {
    const index = tail.search(new RegExp(stopToken, 'iu'));
    ((index >= 0) ? (() => {
      endIndex = Math.min(endIndex, index);
    })() : undefined);
  }
return tail
    .slice(0, endIndex)
    .replace(/^"+/u, '')
    .replace(/"+$/u, '')
    .trim();
})();
}

function extractFragmentedSessionId(window: string) {
const match = window.match(/sessionId[^A-Za-z0-9]{0,12}([A-Za-z]-)?(\d{10,}-[A-Za-z0-9]+)/iu);
return (!match) ? (() => {
    return '';
  })() : (() => {
const candidate = `${match[1] || ''}${match[2] || ''}`;
return normalizeFragmentedSessionId(candidate);
})();
}

function sanitizeExtractedToken(token: string | undefined) {
const normalized = token?.trim() || '';
return (!normalized) ? (() => {
    return '';
  })() : (() => {
const cutoffTokens = ['autoCommand', 'createdAt', 'password', 'tags', 'lastConnect', 'CacheLines', 'servers', 'defaultServerId'];
let endIndex = normalized.length;
for (const tokenStop of cutoffTokens) {
    const index = normalized.search(new RegExp(tokenStop, 'iu'));
    ((index >= 0) ? (() => {
      endIndex = Math.min(endIndex, index);
    })() : undefined);
  }
return normalized
    .slice(0, endIndex)
    .replace(/".*$/u, '')
    .replace(/^[^A-Za-z0-9]+/u, '')
    .replace(/[^A-Za-z0-9._!@#$:-]+$/u, '')
    .trim();
})();
}

function sanitizeExtractedDaemonHostId(value: string | undefined) {
const normalized = value?.trim() || '';
return (!normalized) ? (() => {
    return '';
  })() : (() => {
const match = normalized.match(/[A-Za-z0-9._:-]+/u);
return match?.[0] || '';
})();
}

function parseInlineJsonFromLine(line: string) {
const firstObject = line.indexOf('{');
const firstArray = line.indexOf('[');
const start = [firstObject, firstArray].filter((value) => value >= 0).sort((left, right) => left - right)[0] ?? -1;
return (start < 0) ? (() => {
    return null;
  })() : (() => {
const end = Math.max(line.lastIndexOf('}'), line.lastIndexOf(']'));
return (end <= start) ? (() => {
    return null;
  })() : (() => {
const candidate = line.slice(start, end + 1);
try {
    return JSON.parse(candidate) as unknown;
  } catch {
    return null;
  }
})();
})();
}

function collectJsonValues(lines: string[]) {
  return lines
    .map((line) => parseInlineJsonFromLine(line))
    .filter((value) => value !== null);
}

function extractActiveSessionId(lines: string[]) {
  __policyT1: for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!.trim();
    for (let __policyOnce3 = (!line.includes('zterm:active-session')) ? 1 : 0; __policyOnce3-- > 0;) {
      continue __policyT1;
    }
    const sameLineSessionId = normalizeFragmentedSessionId(line);
    for (let __policyOnce4 = (sameLineSessionId && line === sameLineSessionId) ? 1 : 0; __policyOnce4-- > 0;) {
      return sameLineSessionId;
    }
    const next = lines[index + 1]?.trim() || '';
    const nextSessionId = normalizeFragmentedSessionId(next);
    for (let __policyOnce5 = (nextSessionId && next === nextSessionId) ? 1 : 0; __policyOnce5-- > 0;) {
      return nextSessionId;
    }
    const keyIsFragmented = !line.includes('zterm:active-session') || line !== 'zterm:active-session';
    for (let __policyOnce1 = (keyIsFragmented) ? 1 : 0; __policyOnce1-- > 0;) {
      const fragmentedWindow = lines.slice(index, index + 8).join('');
      const fragmentedMatch = fragmentedWindow.match(/[A-Za-z]-\d{10,}-[A-Za-z0-9]+/u);
      const fragmentedSessionId = normalizeFragmentedSessionId(fragmentedMatch?.[0] || '');
      for (let __policyOnce6 = (fragmentedSessionId) ? 1 : 0; __policyOnce6-- > 0;) {
        return fragmentedSessionId;
      }
    }
  }
  return '';
}

function hasExplicitEmptyOpenTabsTruth(lines: string[]) {
  __policyT2: for (let index = 0; index < lines.length; index += 1) {
    for (let __policyOnce7 = (!lines[index]?.includes('zterm:open-tabs')) ? 1 : 0; __policyOnce7-- > 0;) {
      continue __policyT2;
    }
    const window = normalizeFragmentedWindow(lines.slice(index, index + 4).join(''));
    for (let __policyOnce8 = (/zterm:open-tabs[^A-Za-z0-9]{0,8}[A-Za-z]?\[\]/u.test(window)) ? 1 : 0; __policyOnce8-- > 0;) {
      return true;
    }
  }
  return false;
}

function pickFromOpenTabs(values: unknown[], activeSessionId: string): ApkSmokeBridgeDebugTarget | null {
const arrays = values.filter(Array.isArray) as unknown[][];
const tabs: Record<string, unknown>[] = [];
for (const array of arrays) {
    __policyT3: for (const entry of array) {
      const record = asRecord(entry);
      for (let __policyOnce9 = (!record) ? 1 : 0; __policyOnce9-- > 0;) {
        continue __policyT3;
      }
      const liveRecord = record!;
      ((asString(liveRecord.bridgeHost) && Number.isFinite(asNumber(liveRecord.bridgePort))) ? (() => {
        tabs.push(liveRecord);
      })() : undefined);
    }
  }
return (tabs.length === 0) ? (() => {
    return null;
  })() : (() => {
const preferred = activeSessionId
    ? tabs.find((entry) => asString(entry.sessionId) === activeSessionId) || null
    : null;
const selected = preferred || tabs[0]!;
return {
    source: preferred ? 'active-open-tab' : 'open-tab',
    bridgeHost: asString(selected.bridgeHost),
    bridgePort: Math.max(1, Math.floor(asNumber(selected.bridgePort))),
    authToken: asString(selected.authToken) || undefined,
    sessionId: asString(selected.sessionId) || undefined,
    sessionName: asString(selected.sessionName) || undefined,
    daemonHostId: asString(selected.daemonHostId) || undefined,
  };
})();
}

function pickFromBridgeSettings(values: unknown[]): ApkSmokeBridgeDebugTarget | null {
  __policyT4: for (const value of values) {
    const record = asRecord(value);
    for (let __policyOnce11 = (!record) ? 1 : 0; __policyOnce11-- > 0;) {
      continue __policyT4;
    }
    const liveRecord = record!;
    for (let __policyOnce12 = (!('targetHost' in liveRecord || 'servers' in liveRecord)) ? 1 : 0; __policyOnce12-- > 0;) {
      continue __policyT4;
    }
    const normalized = normalizeBridgeSettings(liveRecord as Partial<BridgeSettings>);
    for (let __policyOnce13 = (normalized.targetHost.trim()) ? 1 : 0; __policyOnce13-- > 0;) {
      return {
        source: 'bridge-settings-target',
        bridgeHost: normalized.targetHost.trim(),
        bridgePort: Math.max(1, Math.floor(normalized.targetPort || 3333)),
        authToken: normalized.targetAuthToken?.trim() || undefined,
      };
    }
    const defaultServer = normalized.servers.find((server) => server.id === normalized.defaultServerId) || normalized.servers[0] || null;
    for (let __policyOnce14 = (defaultServer && defaultServer.targetHost.trim()) ? 1 : 0; __policyOnce14-- > 0;) {
      return {
        source: 'bridge-settings-server',
        bridgeHost: defaultServer.targetHost.trim(),
        bridgePort: Math.max(1, Math.floor(defaultServer.targetPort || 3333)),
        authToken: defaultServer.authToken?.trim() || undefined,
        daemonHostId: defaultServer.relayHostId?.trim() || undefined,
      };
    }
  }
  return null;
}

function pickFromHosts(values: unknown[]): ApkSmokeBridgeDebugTarget | null {
  const arrays = values.filter(Array.isArray) as unknown[][];
  for (const array of arrays) {
    __policyT5: for (const entry of array) {
      const record = asRecord(entry);
      for (let __policyOnce15 = (!record) ? 1 : 0; __policyOnce15-- > 0;) {
        continue __policyT5;
      }
      const liveRecord = record!;
      const bridgeHost = asString(liveRecord.bridgeHost);
      const bridgePort = asNumber(liveRecord.bridgePort);
      for (let __policyOnce16 = (!bridgeHost || !Number.isFinite(bridgePort)) ? 1 : 0; __policyOnce16-- > 0;) {
        continue __policyT5;
      }
      return {
        source: 'host',
        bridgeHost,
        bridgePort: Math.max(1, Math.floor(bridgePort)),
        authToken: asString(liveRecord.authToken) || undefined,
        daemonHostId: asString(liveRecord.daemonHostId) || undefined,
        sessionName: asString(liveRecord.sessionName) || undefined,
      };
    }
  }
  return null;
}

function collectFragmentedOpenTabTargets(lines: string[]) {
  const candidates: ApkSmokeBridgeDebugTarget[] = [];
  __policyT6: for (let index = 0; index < lines.length; index += 1) {
    for (let __policyOnce17 = (!lines[index]?.includes('zterm:open-tabs')) ? 1 : 0; __policyOnce17-- > 0;) {
      continue __policyT6;
    }
    const window = normalizeFragmentedWindow(lines.slice(index, index + 12).join(''));
    const bridgeHost = extractIpv4Value(window, 'bridgeHost');
    const bridgePort = extractPortValue(window, 'bridgePort|Port');
    for (let __policyOnce18 = (!bridgeHost || !Number.isFinite(bridgePort)) ? 1 : 0; __policyOnce18-- > 0;) {
      continue __policyT6;
    }
    const sessionId = extractFragmentedSessionId(window) || undefined;
    const authToken = sanitizeExtractedToken(
      extractDelimitedFragment(window, 'authToken', ['autoCommand', 'createdAt', 'password', 'tags', 'lastConnect', 'sessionName', 'bridgeHost', 'bridgePort']),
    )
      || undefined;
    const daemonHostId = sanitizeExtractedDaemonHostId(
      extractDelimitedFragment(window, 'daemonHostId', ['authToken', 'autoCommand', 'createdAt', 'bridgeHost', 'bridgePort']),
    )
      || undefined;
    const sessionName = extractDelimitedFragment(window, 'sessionName', ['authToken', 'password', 'tags', 'lastConnect', 'bridgeHost', 'bridgePort'])
      || undefined;
    candidates.push({
      source: 'open-tab',
      bridgeHost,
      bridgePort: Math.max(1, Math.floor(bridgePort)),
      authToken,
      sessionId,
      sessionName,
      daemonHostId,
    });
  }
  return candidates;
}

function pickFromFragmentedOpenTabs(lines: string[], activeSessionId: string) {
const candidates = collectFragmentedOpenTabTargets(lines);
return (candidates.length === 0) ? (() => {
    return null;
  })() : (() => {
const preferred = activeSessionId
    ? candidates.find((candidate) => candidate.sessionId === activeSessionId) || null
    : null;
return (preferred) ? (() => {
    return {
      ...preferred,
      source: 'active-open-tab' as const,
    };
  })() : (() => {
return candidates[0] || null;
})();
})();
}

function pickFromFragmentedBridgeSettings(lines: string[]) {
  __policyT7: for (let index = 0; index < lines.length; index += 1) {
    for (let __policyOnce19 = (!lines[index]?.includes('bridge-settings')) ? 1 : 0; __policyOnce19-- > 0;) {
      continue __policyT7;
    }
    const window = normalizeFragmentedWindow(lines.slice(index, index + 8).join(''));
    const bridgeHost = extractIpv4Value(window, 'targetHost');
    const bridgePort = extractPortValue(window, 'targetPort|Port');
    for (let __policyOnce20 = (!bridgeHost || !Number.isFinite(bridgePort)) ? 1 : 0; __policyOnce20-- > 0;) {
      continue __policyT7;
    }
    const authToken = sanitizeExtractedToken(
      extractDelimitedFragment(window, 'AuthToken|authToken', ['CacheLines', 'servers', 'defaultServerId', 'signalServer', 'turnServer']),
    )
      || undefined;
    return {
      source: 'bridge-settings-target',
      bridgeHost,
      bridgePort: Math.max(1, Math.floor(bridgePort)),
      authToken,
    } satisfies ApkSmokeBridgeDebugTarget;
  }
  return null;
}

function isLikelyCanonicalBridgeAuthToken(token: string | undefined) {
const normalized = token?.trim() || '';
return (!normalized) ? (() => {
    return false;
  })() : (!/^[A-Za-z0-9._:-]+$/u.test(normalized)) ? (() => {
    return false;
  })() : (() => {
return /[A-Za-z]{2,}/u.test(normalized);
})();
}

export function extractApkSmokeBridgeDebugTargetFromStorageDump(rawDump: string): {
  activeSessionId: string | null;
  parsedJsonCount: number;
  target: ApkSmokeBridgeDebugTarget | null;
} {
  const lines = rawDump
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const activeSessionId = extractActiveSessionId(lines);
  const jsonValues = collectJsonValues(lines);
  const bridgeSettingsTarget = pickFromBridgeSettings(jsonValues)
    || pickFromFragmentedBridgeSettings(lines)
    || null;
  const explicitEmptyOpenTabsTruth = hasExplicitEmptyOpenTabsTruth(lines);
  const openTabTarget = explicitEmptyOpenTabsTruth
    ? null
    : (
        pickFromOpenTabs(jsonValues, activeSessionId)
        || pickFromFragmentedOpenTabs(lines, activeSessionId)
        || null
      );
  const target = (() => {
return (openTabTarget && bridgeSettingsTarget) ? (() => {
      return {
        ...openTabTarget,
        authToken: isLikelyCanonicalBridgeAuthToken(openTabTarget.authToken)
          ? openTabTarget.authToken
          : (bridgeSettingsTarget.authToken || openTabTarget.authToken),
      } satisfies ApkSmokeBridgeDebugTarget;
    })() : (() => {
return openTabTarget
      || bridgeSettingsTarget
      || pickFromHosts(jsonValues)
      || null;
})();
})();
  return {
    activeSessionId: activeSessionId || null,
    parsedJsonCount: jsonValues.length,
    target,
  };
}

function parseStorageJsonValues(snapshot: Record<string, unknown>) {
  const values: unknown[] = [];
  __policyT8: for (const rawValue of Object.values(snapshot)) {
    for (let __policyOnce21 = (typeof rawValue !== 'string' || !rawValue.trim()) ? 1 : 0; __policyOnce21-- > 0;) {
      continue __policyT8;
    }
    try {
      values.push(JSON.parse(rawValue as string) as unknown);
    } catch {
      continue __policyT8;
    }
  }
  return values;
}

function resolveStorageActiveSessionId(snapshot: Record<string, unknown>) {
const explicit = asString(snapshot['zterm:active-session']);
return (explicit) ? (() => {
    return explicit;
  })() : (() => {
const rawLayout = snapshot['zterm:terminal-layout'];
return (typeof rawLayout !== 'string' || !rawLayout.trim()) ? (() => {
    return '';
  })() : (() => {
let layout: Record<string, unknown>;
try {
    layout = asRecord(JSON.parse(rawLayout)) || {};
  } catch {
    return '';
  }
const panes = Array.isArray(layout.panes) ? layout.panes : [];
const activePane = panes.find((pane) => {
    const record = asRecord(pane);
    return asString(record?.id) === asString(layout.activePaneId);
  });
const tabs = Array.isArray(asRecord(activePane)?.tabs) ? asRecord(activePane)?.tabs as unknown[] : [];
const activeTabId = asString(asRecord(activePane)?.activeTabId);
const activeTab = tabs.find((tab) => asString(asRecord(tab)?.id) === activeTabId);
return asString(asRecord(activeTab)?.sessionId);
})();
})();
}

export function extractApkSmokeBridgeDebugTargetFromLocalStorageSnapshot(
  snapshot: Record<string, unknown>,
): {
  activeSessionId: string | null;
  parsedJsonCount: number;
  target: ApkSmokeBridgeDebugTarget | null;
} {
  const activeSessionId = resolveStorageActiveSessionId(snapshot);
  const jsonValues = parseStorageJsonValues(snapshot);
  const openTabsValue = snapshot['zterm:open-tabs'];
  let openTabs: unknown[] = [];
  ((typeof openTabsValue === 'string' && openTabsValue.trim()) ? (() => {
    try {
      const parsed = JSON.parse(openTabsValue);
      openTabs = Array.isArray(parsed) ? parsed : [];
    } catch {
      openTabs = [];
    }
  })() : undefined);
  const hasOpenTabs = openTabs.length > 0;
  const target = hasOpenTabs
    ? (
        activeSessionId
          ? pickFromOpenTabs([openTabs.filter((entry) => asString(asRecord(entry)?.sessionId) === activeSessionId)], activeSessionId)
          : null
      )
    : pickFromBridgeSettings(jsonValues);
  return {
    activeSessionId: activeSessionId || null,
    parsedJsonCount: jsonValues.length,
    target,
  };
}
