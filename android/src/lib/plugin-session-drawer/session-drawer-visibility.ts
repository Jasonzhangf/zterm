// @policy-table
// Drawer visibility truth. Classify only from the daemon-owned Collab
// projection; the client never infers a role from a session name.
import type { TerminalSessionCollabProjection } from '@zterm/shared/protocol';

export const SESSION_DRAWER_FILTER_STORAGE_KEY = 'zterm:session-drawer-filter:v1';

export const SESSION_DRAWER_FILTER_MODES = [
  'all',
  'only-master',
  'hide-worker',
] as const;

export type SessionDrawerFilterMode = (typeof SESSION_DRAWER_FILTER_MODES)[number];
export type SessionDrawerFilterClass = 'master' | 'worker' | 'unclassified';

export interface SessionDrawerFilterConfig {
  version: 2;
  mode: SessionDrawerFilterMode;
  hiddenSessionNames: string[];
  hiddenHostKeys?: string[];
}

export const DEFAULT_SESSION_DRAWER_FILTER_CONFIG: SessionDrawerFilterConfig = {
  version: 2,
  mode: 'all',
  hiddenSessionNames: [],
};

export const SESSION_DRAWER_FILTER_LABELS: Record<SessionDrawerFilterMode, string> = {
  all: '全部',
  'only-master': '仅 master',
  'hide-worker': '隐藏 worker',
};

function normalizeMode(value: string | undefined): SessionDrawerFilterMode {
  // Legacy 'hide-subagent' from the manual name-list era now maps to
  // 'hide-worker'; Collab classifies workers, so the old label hides them.
  const candidate = value === 'hide-subagent' ? 'hide-worker' : value;
  return (SESSION_DRAWER_FILTER_MODES as readonly string[]).includes(candidate || '')
    ? (candidate as SessionDrawerFilterMode)
    : DEFAULT_SESSION_DRAWER_FILTER_CONFIG.mode;
}

function normalizeNameList(names: unknown): string[] {
return (!Array.isArray(names)) ? (() => {
    return [];
  })() : (() => {
const seen = new Set<string>();
const normalized: string[] = [];
__policyT1: for (const raw of names) {
    for (let __policyOnce1 = (typeof raw !== 'string') ? 1 : 0; __policyOnce1-- > 0;) {
      continue __policyT1;
    }
    const name = raw.trim();
    for (let __policyOnce2 = (!name || seen.has(name)) ? 1 : 0; __policyOnce2-- > 0;) {
      continue __policyT1;
    }
    seen.add(name);
    normalized.push(name);
  }
return normalized;
})();
}

export function createDefaultSessionDrawerFilterConfig(): SessionDrawerFilterConfig {
  return {
    version: 2,
    mode: DEFAULT_SESSION_DRAWER_FILTER_CONFIG.mode,
    hiddenSessionNames: [],
  };
}

export function normalizeSessionDrawerFilterConfig(value: unknown): SessionDrawerFilterConfig {
  const candidate = value && typeof value === 'object'
    ? value as Partial<SessionDrawerFilterConfig>
    : {};
  // Legacy v1 configs carried manual role name lists. Those lists are no
  // longer authoritative, and only hidden session names survive migration.
  const hiddenHostKeys = normalizeNameList(candidate.hiddenHostKeys);
  return {
    version: 2,
    mode: normalizeMode(
      typeof candidate.mode === 'string' ? candidate.mode : undefined,
    ),
    hiddenSessionNames: normalizeNameList(candidate.hiddenSessionNames),
    ...(hiddenHostKeys.length > 0 ? { hiddenHostKeys } : {}),
  };
}

export function serializeSessionDrawerFilterConfig(config: SessionDrawerFilterConfig): string {
  return JSON.stringify(normalizeSessionDrawerFilterConfig(config));
}

export function parseSessionDrawerFilterConfig(raw: string | null | undefined): SessionDrawerFilterConfig {
return (!raw) ? (() => {
    return createDefaultSessionDrawerFilterConfig();
  })() : (() => {
try {
    return normalizeSessionDrawerFilterConfig(JSON.parse(raw) as unknown);
  } catch {
    return createDefaultSessionDrawerFilterConfig();
  }
})();
}

export function resolveSessionNameForVisibility(input: {
  sessionName?: string | null;
}): string {
  return typeof input.sessionName === 'string' ? input.sessionName.trim() : '';
}

export function classifySessionDrawerVisibility(
  collab: TerminalSessionCollabProjection | null | undefined,
): SessionDrawerFilterClass {
return (collab?.role === 'ceo' || collab?.role === 'master') ? (() => {
    return 'master' as SessionDrawerFilterClass;
  })() : (collab?.role === 'worker') ? (() => {
    return 'worker' as SessionDrawerFilterClass;
  })() : (() => {
return 'unclassified' as SessionDrawerFilterClass;
})();
}

export function sessionMatchesDrawerVisibility(
  sessionClass: SessionDrawerFilterClass,
  mode: SessionDrawerFilterMode,
): boolean {
return (mode === 'only-master') ? (() => {
    return sessionClass === 'master';
  })() : (mode === 'hide-worker') ? (() => {
    return sessionClass !== 'worker';
  })() : (() => {
return true;
})();
}

export function hideSessionName(
  config: SessionDrawerFilterConfig,
  sessionName: string,
): SessionDrawerFilterConfig {
const normalized = normalizeSessionDrawerFilterConfig(config);
const name = sessionName.trim();
return (!name || normalized.hiddenSessionNames.includes(name)) ? (() => {
    return normalized;
  })() : (() => {
return {
    ...normalized,
    hiddenSessionNames: [...normalized.hiddenSessionNames, name],
  };
})();
}

export function restoreHiddenSessionName(
  config: SessionDrawerFilterConfig,
  sessionName: string,
): SessionDrawerFilterConfig {
const normalized = normalizeSessionDrawerFilterConfig(config);
const name = sessionName.trim();
return (!name || !normalized.hiddenSessionNames.includes(name)) ? (() => {
    return normalized;
  })() : (() => {
return {
    ...normalized,
    hiddenSessionNames: normalized.hiddenSessionNames.filter((item) => item !== name),
  };
})();
}

export function restoreAllHiddenSessions(config: SessionDrawerFilterConfig): SessionDrawerFilterConfig {
  return {
    ...normalizeSessionDrawerFilterConfig(config),
    hiddenSessionNames: [],
  };
}

export function hideHostKey(
  config: SessionDrawerFilterConfig,
  hostKey: string,
): SessionDrawerFilterConfig {
const normalized = normalizeSessionDrawerFilterConfig(config);
const key = hostKey.trim();
const current = normalized.hiddenHostKeys ?? [];
return (!key || current.includes(key)) ? (() => {
    return normalized;
  })() : (() => {
return {
    ...normalized,
    hiddenHostKeys: [...current, key],
  };
})();
}

export function restoreHiddenHostKey(
  config: SessionDrawerFilterConfig,
  hostKey: string,
): SessionDrawerFilterConfig {
const normalized = normalizeSessionDrawerFilterConfig(config);
const key = hostKey.trim();
const current = normalized.hiddenHostKeys ?? [];
return (!key || !current.includes(key)) ? (() => {
    return normalized;
  })() : (() => {
const next = current.filter((item) => item !== key);
return (next.length === 0) ? (() => {
    const { hiddenHostKeys: _omitted, ...rest } = normalized;
    return rest;
  })() : (() => {
return {
    ...normalized,
    hiddenHostKeys: next,
  };
})();
})();
}

export function restoreAllHiddenHosts(config: SessionDrawerFilterConfig): SessionDrawerFilterConfig {
  const normalized = normalizeSessionDrawerFilterConfig(config);
  const { hiddenHostKeys: _omitted, ...rest } = normalized;
  return rest;
}

export function filterSessionsByDrawerVisibility<T>(
  sessions: readonly T[],
  config: SessionDrawerFilterConfig,
  resolveSessionName: (session: T) => string,
  resolveCollab?: (session: T) => TerminalSessionCollabProjection | null | undefined,
): T[] {
  const normalized = normalizeSessionDrawerFilterConfig(config);
  const hiddenSessionNames = new Set(normalized.hiddenSessionNames);
  return sessions.filter((session) => {
const sessionName = resolveSessionName(session).trim();
return (sessionName && hiddenSessionNames.has(sessionName)) ? (() => {
      return false;
    })() : (() => {
const sessionClass = classifySessionDrawerVisibility(
      resolveCollab?.(session),
    );
return sessionMatchesDrawerVisibility(sessionClass, normalized.mode);
})();
});
}
