// @policy-table
import { decideWorkspaceFact } from '@zterm/shared/workspace/workspace-policy-wasm';
import {
  createDefaultWorkspaceState,
  distributeEvenPaneSizes,
  sessionSemanticOwnersMatch,
  type SplitTreeNode,
} from '@zterm/shared';
import {
  STORAGE_KEYS,
  type AndroidWorkspacePane,
  type AndroidWorkspaceState,
  type AndroidWorkspaceTab,
  type Host,
  type RemoteWindowStreamTargetManifest,
  type Session,
  type TerminalLayoutState,
  type WorkspaceBook,
  type WorkspaceContent,
} from './types';
import { extractCanonicalAppName } from '@zterm/shared';
import { getBrowserStorage } from './browser-storage';
import type { LocalSyncedLayoutBinding } from '@zterm/shared/workspace/synced-layout';
import { MAX_QUAD_PANES, MIN_QUAD_PANES } from './workspace-split-tree';

const WORKSPACE_BOOK_STORAGE_KEY = 'zterm:workspace-book';
const NAMED_LAYOUTS_KEY = 'zterm:workspace-layouts:v1';
const LAYOUT_SYNC_BINDINGS_KEY = 'zterm:workspace-layout-sync-bindings:v1';

function readNamedLayouts(): Map<string, AndroidWorkspaceState> {
const raw = getBrowserStorage()?.getItem(NAMED_LAYOUTS_KEY);
return (raw == null) ? (() => { return new Map(); })() : (() => {
const records: unknown = JSON.parse(raw);
return (!Array.isArray(records)) ? (() => { throw new Error('保存的布局列表无效'); })() : (() => {
const layouts = new Map<string, AndroidWorkspaceState>();
for (const record of records) {
    ((!Array.isArray(record) || typeof record[0] !== 'string' || !record[0].trim() || layouts.has(record[0])) ? (() => {
      throw new Error('保存的布局名称无效');
    })() : undefined);
    layouts.set(record[0], normalizeAndroidWorkspaceState(record[1]));
  }
return layouts;
})();
})();
}

export function saveWorkspaceLayout(name: string, layout: AndroidWorkspaceState): void {
const key = name.trim();
return (!key) ? (() => { throw new Error('请输入布局名称'); })() : (() => {
const storage = getBrowserStorage();
return (!storage) ? (() => { throw new Error('当前设备无法保存布局'); })() : (() => {
const layouts = readNamedLayouts();
const snapshot = normalizeAndroidWorkspaceState(layout);
for (const pane of snapshot.panes) {
    for (const tab of pane.tabs) {
      // Only TUI tabs reference persisted terminal sessions. Streams resolve
      // the target from its host on launch, never from a live control session.
      ((tab.content && tab.content.kind !== 'tui') ? (() => {
        tab.sessionId = tab.id;
        ((tab.content.kind === 'stream' || tab.content.kind === 'host-browser') ? (() => {
          const explicitAppSource = tab.content.ownerName?.trim()
            || (tab.content.title?.includes(' · ') ? tab.content.title : undefined);
          const canonicalOwner = extractCanonicalAppName(explicitAppSource, tab.content.appBundleId);
          ((canonicalOwner) ? (() => {
            tab.content.ownerName = canonicalOwner;
          })() : undefined);
        })() : undefined);
      })() : undefined);
    }
  }
layouts.set(key, snapshot);
storage.setItem(NAMED_LAYOUTS_KEY, JSON.stringify([...layouts]));
})();
})();
}

export function loadWorkspaceLayout(name: string): AndroidWorkspaceState | null {
  return readNamedLayouts().get(name.trim()) ?? null;
}

export function listWorkspaceLayouts(): string[] {
  return [...readNamedLayouts().keys()];
}

export function renameWorkspaceLayout(oldName: string, newName: string): void {
const from = oldName.trim();
const to = newName.trim();
return (!from || !to) ? (() => { throw new Error('请输入有效的布局名称'); })() : (() => {
const storage = getBrowserStorage();
return (!storage) ? (() => { throw new Error('当前设备无法修改布局'); })() : (() => {
const layouts = readNamedLayouts();
const target = layouts.get(from);
return (!target) ? (() => { throw new Error(`未找到布局：${from}`); })() : (from === to) ? (() => { return; })() : (layouts.has(to)) ? (() => { throw new Error(`已存在同名布局：${to}`); })() : (() => {
const next = new Map<string, AndroidWorkspaceState>();
for (const [k, v] of layouts.entries()) {
    next.set(k === from ? to : k, v);
  }
storage.setItem(NAMED_LAYOUTS_KEY, JSON.stringify([...next]));
renameWorkspaceLayoutSyncBinding(from, to);
})();
})();
})();
}

export function deleteWorkspaceLayout(name: string): boolean {
const key = name.trim();
return (!key) ? (() => { return false; })() : (() => {
const storage = getBrowserStorage();
return (!storage) ? (() => { throw new Error('当前设备无法删除布局'); })() : (() => {
const layouts = readNamedLayouts();
return (!layouts.delete(key)) ? (() => { return false; })() : (() => {
storage.setItem(NAMED_LAYOUTS_KEY, JSON.stringify([...layouts]));
deleteWorkspaceLayoutSyncBinding(key);
return true;
})();
})();
})();
}

export function readWorkspaceLayoutSyncBindings(): Record<string, LocalSyncedLayoutBinding> {
const raw = getBrowserStorage()?.getItem(LAYOUT_SYNC_BINDINGS_KEY);
return (!raw) ? (() => { return {}; })() : (() => {
try {
    const parsed = JSON.parse(raw) as unknown;
    for (let __policyOnce3 = (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) ? 1 : 0; __policyOnce3-- > 0;) { return {}; }
    return parsed as Record<string, LocalSyncedLayoutBinding>;
  } catch {
    return {};
  }
})();
}

export function upsertWorkspaceLayoutSyncBinding(
  layoutName: string,
  binding: LocalSyncedLayoutBinding,
): void {
const key = layoutName.trim();
const storage = getBrowserStorage();
return (!key || !storage) ? (() => { return; })() : (() => {
const all = readWorkspaceLayoutSyncBindings();
all[key] = binding;
storage.setItem(LAYOUT_SYNC_BINDINGS_KEY, JSON.stringify(all));
})();
}

export function deleteWorkspaceLayoutSyncBinding(layoutName: string): void {
const key = layoutName.trim();
const storage = getBrowserStorage();
return (!key || !storage) ? (() => { return; })() : (() => {
const all = readWorkspaceLayoutSyncBindings();
return (!(key in all)) ? (() => { return; })() : (() => {
delete all[key];
storage.setItem(LAYOUT_SYNC_BINDINGS_KEY, JSON.stringify(all));
})();
})();
}

export function renameWorkspaceLayoutSyncBinding(oldName: string, newName: string): void {
const from = oldName.trim();
const to = newName.trim();
const storage = getBrowserStorage();
return (!from || !to || from === to || !storage) ? (() => { return; })() : (() => {
const all = readWorkspaceLayoutSyncBindings();
return (!(from in all)) ? (() => { return; })() : (() => {
all[to] = all[from];
delete all[from];
storage.setItem(LAYOUT_SYNC_BINDINGS_KEY, JSON.stringify(all));
})();
})();
}

type StreamContent = Exclude<WorkspaceContent, { kind: 'tui' }>;


export function workspaceStreamMetadata(value: Pick<StreamContent, 'title' | 'appBundleId' | 'ownerName'>) {
  return {
    ...(typeof value.title === 'string' && value.title.trim() ? { title: value.title.trim() } : {}),
    ...(typeof value.appBundleId === 'string' && value.appBundleId.trim() ? { appBundleId: value.appBundleId.trim() } : {}),
    ...(typeof value.ownerName === 'string' && value.ownerName.trim() ? { ownerName: value.ownerName.trim() } : {}),
  };
}

function stripHostPort(value: string): string {
const trimmed = value.trim();
const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(trimmed);
return (bracketed?.[1]) ? (() => { return bracketed[1]; })() : (() => {
const hostPort = /^([^:]+):(\d+)$/.exec(trimmed);
return hostPort?.[1] ? hostPort[1] : trimmed;
})();
}

function extractConnectionRefTokens(ref: string): {
  canonicalTokens: ReadonlySet<string>;
  endpointTokens: ReadonlySet<string>;
} {
  const canonicalTokens = new Set<string>([ref]);
  const endpointTokens = new Set<string>([ref, stripHostPort(ref)]);
  ((ref.startsWith('relay-device:')) ? (() => {
    const rest = ref.slice('relay-device:'.length).trim();
    const colon = rest.indexOf(':');
    const deviceId = (colon >= 0 ? rest.slice(0, colon) : rest).trim();
    const remainder = (colon >= 0 ? rest.slice(colon + 1) : '').trim();
    ((deviceId) ? (() => { canonicalTokens.add(deviceId); })() : undefined);
    ((remainder) ? (() => {
      canonicalTokens.add(remainder);
      endpointTokens.add(remainder);
      endpointTokens.add(stripHostPort(remainder));
    })() : undefined);
  })() : (() => { ((ref.startsWith('bridge-preset:')) ? (() => {
    const rest = ref.slice('bridge-preset:'.length).trim();
    const daemonIdx = rest.indexOf('::daemon:');
    const endpointPart = (daemonIdx >= 0 ? rest.slice(0, daemonIdx) : rest).trim();
    const daemonId = daemonIdx >= 0 ? rest.slice(daemonIdx + '::daemon:'.length).trim() : '';
    ((daemonId) ? (() => { canonicalTokens.add(daemonId); })() : undefined);
    ((endpointPart) ? (() => {
      canonicalTokens.add(endpointPart);
      endpointTokens.add(endpointPart);
      endpointTokens.add(stripHostPort(endpointPart));
    })() : undefined);
    ((rest && rest !== endpointPart) ? (() => {
      canonicalTokens.add(rest);
      endpointTokens.add(rest);
    })() : undefined);
  })() : undefined); })());
  return { canonicalTokens, endpointTokens };
}

// @table:decisions object=SyncedWindowGroupSync module=workspace_persistence
const WORKSPACE_HOST_RESOLUTION_ROWS = [
  { tier: 'id', fact: 'id' },
  { tier: 'canonical', fact: 'canonical' },
  { tier: 'endpoint', fact: 'endpoint' },
  { tier: 'none', fact: 'none' },
] as const;

/** Resolves a persisted workspace connectionRef to its live Host record across id, canonical IDs, and endpoint IPs. */
export function resolveWorkspaceHostByConnectionRef(
  hosts: readonly Host[],
  connectionRef: string | undefined,
): Host | undefined {
const ref = connectionRef?.trim();
return (!ref || hosts.length === 0) ? (() => { return undefined; })() : (() => {
const { canonicalTokens, endpointTokens } = extractConnectionRefTokens(ref);
const byId = hosts.find((host) => host.id.trim() === ref);
const canonicalMatches = hosts.filter((host) => {
    const ids = [host.daemonHostId?.trim(), host.relayHostId?.trim(), host.relayDeviceId?.trim()];
    return ids.some((id) => Boolean(id && canonicalTokens.has(id)));
  });
const endpointMatches = hosts.filter((host) => {
    const bridgeHost = host.bridgeHost?.trim() || '';
    const bridgeEndpoint = bridgeHost && host.bridgePort ? `${bridgeHost}:${host.bridgePort}` : '';
    const candidateHosts = [
      bridgeHost,
      bridgeEndpoint,
      host.tailscaleHost?.trim() || '',
      host.ipv4Host?.trim() || '',
      host.ipv6Host?.trim() || '',
      ...(host.relayEndpointCandidates ?? []).flatMap((candidate) => {
        const ch = candidate.host?.trim() || '';
        return ch ? [ch, candidate.port ? `${ch}:${candidate.port}` : ''] : [];
      }),
    ].filter(Boolean);
    return candidateHosts.some((item) => endpointTokens.has(item) || endpointTokens.has(stripHostPort(item)));
  });
const matchedByTier = {
    id: Boolean(byId),
    canonical: canonicalMatches.length === 1,
    endpoint: endpointMatches.length === 1,
    none: true,
  } as const;
const decision = decideWorkspaceFact(WORKSPACE_HOST_RESOLUTION_ROWS, matchedByTier);
__policySw1: {
const __policyDisc1 = (decision.tier);
let __policyActive1 = false;
__policyActive1 = __policyActive1 || __policyDisc1 === ('id');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
return byId;
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('canonical');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
return canonicalMatches[0];
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('endpoint');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
return endpointMatches[0];
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('none');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
return undefined;
}
}
})();
}

export function workspaceStreamHost(hosts: readonly Host[], session: Session) {
  const matches = hosts.filter(host => sessionSemanticOwnersMatch(host, session));
  return matches.find(host => host.id === session.hostId) ?? (matches.length === 1 ? matches[0] : undefined);
}

export function workspaceStreamSelection(
  connectionRef: string,
  target: RemoteWindowStreamTargetManifest,
  kind: StreamContent['kind'],
  options?: { streamIsolation?: 'solo' },
): StreamContent {
  const adapted = target.adaptedAppTarget;
  return {
    kind,
    connectionRef,
    targetRef: target.streamTargetId,
    ...workspaceStreamMetadata(target.videoTarget),
    ...(adapted
      ? {
          adaptedAppRef: adapted.streamTargetId,
          ...(adapted.videoTarget.appBundleId?.trim() ? { adaptedAppBundleId: adapted.videoTarget.appBundleId.trim() } : {}),
          ...(adapted.videoTarget.ownerName?.trim() ? { adaptedAppOwnerName: adapted.videoTarget.ownerName.trim() } : {}),
          ...(adapted.videoTarget.title?.trim() ? { adaptedAppTitle: adapted.videoTarget.title.trim() } : {}),
        }
      : {}),
    ...(options?.streamIsolation === 'solo' ? { streamIsolation: 'solo' as const } : {}),
  };
}

function normalizeWorkspaceContent(input: unknown): WorkspaceContent {
return (!input || typeof input !== 'object') ? (() => { throw new Error('workspace content must be an object'); })() : (() => {
const value = input as Partial<WorkspaceContent>;
return (value.kind === 'tui' && typeof value.sessionId === 'string' && value.sessionId.trim()) ? (() => {
    return { kind: 'tui', sessionId: value.sessionId.trim(), ...(typeof value.connectionRef === 'string' ? { connectionRef: value.connectionRef } : {}) };
  })() : ((value.kind === 'stream' || value.kind === 'host-browser')
    && typeof value.connectionRef === 'string' && value.connectionRef.trim()
    && typeof value.targetRef === 'string' && value.targetRef.trim()) ? (() => {
    const adaptedAppRef = typeof value.adaptedAppRef === 'string' && value.adaptedAppRef.trim() ? value.adaptedAppRef.trim() : undefined;
    const adaptedAppBundleId = typeof value.adaptedAppBundleId === 'string' && value.adaptedAppBundleId.trim() ? value.adaptedAppBundleId.trim() : undefined;
    const adaptedAppOwnerName = typeof value.adaptedAppOwnerName === 'string' && value.adaptedAppOwnerName.trim() ? value.adaptedAppOwnerName.trim() : undefined;
    const adaptedAppTitle = typeof value.adaptedAppTitle === 'string' && value.adaptedAppTitle.trim() ? value.adaptedAppTitle.trim() : undefined;
    return {
      kind: value.kind,
      connectionRef: value.connectionRef.trim(),
      targetRef: value.targetRef.trim(),
      ...workspaceStreamMetadata(value),
      ...(adaptedAppRef ? { adaptedAppRef } : {}),
      ...(adaptedAppBundleId ? { adaptedAppBundleId } : {}),
      ...(adaptedAppOwnerName ? { adaptedAppOwnerName } : {}),
      ...(adaptedAppTitle ? { adaptedAppTitle } : {}),
      ...(value.streamIsolation === 'solo' ? { streamIsolation: 'solo' as const } : {}),
    };
  })() : (() => {
throw new Error('workspace content has an invalid kind or stable reference');
})();
})();
}

export function normalizeWorkspaceBook(input: unknown): WorkspaceBook {
return (!input || typeof input !== 'object') ? (() => { throw new Error('workspace book must be an object'); })() : (() => {
const candidate = input as Partial<WorkspaceBook>;
return (candidate.version !== 1 || !Array.isArray(candidate.pages) || candidate.pages.length === 0) ? (() => {
    throw new Error('workspace book must declare version 1 and at least one page');
  })() : (() => {
const ids = new Set<string>();
const pages = candidate.pages.map((page, index) => {
return (!page || typeof page !== 'object' || typeof page.id !== 'string' || !page.id.trim() || ids.has(page.id)) ? (() => {
      throw new Error(`workspace book page ${index} requires a unique id`);
    })() : (() => {
ids.add(page.id);
const layout = normalizeAndroidWorkspaceState(page.layout);
for (const pane of layout.panes) {
      for (const tab of pane.tabs) tab.content ??= { kind: 'tui', sessionId: tab.sessionId };
    }
return { id: page.id, title: typeof page.title === 'string' ? page.title : page.id, layout };
})();
});
const activeWorkspaceId = typeof candidate.activeWorkspaceId === 'string' && ids.has(candidate.activeWorkspaceId)
    ? candidate.activeWorkspaceId : pages[0]!.id;
return { version: 1, activeWorkspaceId, autoRestore: candidate.autoRestore !== false, pages };
})();
})();
}

export function readPersistedWorkspaceBook(): WorkspaceBook | null {
const raw = getBrowserStorage()?.getItem(WORKSPACE_BOOK_STORAGE_KEY);
return (raw === null || raw === undefined) ? (() => { return null; })() : (() => {
return normalizeWorkspaceBook(JSON.parse(raw));
})();
}

export function persistWorkspaceBook(book: WorkspaceBook): void {
const storage = getBrowserStorage();
return (!storage) ? (() => { return; })() : (() => {
storage.setItem(WORKSPACE_BOOK_STORAGE_KEY, JSON.stringify(normalizeWorkspaceBook(book)));
})();
}

export function createEmptyWorkspaceBook(): WorkspaceBook {
  const pageId = 'workspace-1';
  const paneId = 'pane-workspace-1';
  return {
    version: 1,
    activeWorkspaceId: pageId,
    autoRestore: true,
    pages: [{
      id: pageId,
      title: '工作区 1',
      layout: { panes: [{ id: paneId, size: 1, tabs: [], activeTabId: '' }], activePaneId: paneId },
    }],
  };
}

function normalizeAndroidWorkspaceTab(input: unknown, paneIndex: number, tabIndex: number): AndroidWorkspaceTab {
return (!input || typeof input !== 'object') ? (() => {
    throw new Error(`workspace pane ${paneIndex} tab ${tabIndex} must be an object`);
  })() : (() => {
const candidate = input as Partial<AndroidWorkspaceTab>;
const id = typeof candidate.id === 'string' && candidate.id.trim() ? candidate.id.trim() : '';
const sessionId = typeof candidate.sessionId === 'string' && candidate.sessionId.trim()
    ? candidate.sessionId.trim()
    : '';
return (!id || !sessionId) ? (() => {
    throw new Error(`workspace pane ${paneIndex} tab ${tabIndex} must declare explicit id and sessionId`);
  })() : (() => {
const content = candidate.content === undefined ? undefined : normalizeWorkspaceContent(candidate.content);
return { id, sessionId, ...(content ? { content } : {}) };
})();
})();
}

function normalizeAndroidWorkspacePane(input: unknown, index: number): AndroidWorkspacePane {
return (!input || typeof input !== 'object') ? (() => {
    throw new Error(`workspace pane ${index} must be an object`);
  })() : (() => {
const candidate = input as Partial<AndroidWorkspacePane>;
return (!Array.isArray(candidate.tabs)) ? (() => {
    throw new Error(`workspace pane ${index} must declare tabs`);
  })() : (() => {
const tabs = candidate.tabs.map((tab, tabIndex) => normalizeAndroidWorkspaceTab(tab, index, tabIndex));
const id = typeof candidate.id === 'string' && candidate.id.trim()
    ? candidate.id.trim()
    : '';
return (!id || typeof candidate.size !== 'number' || !Number.isFinite(candidate.size) || candidate.size <= 0) ? (() => {
    throw new Error(`workspace pane ${index} must declare explicit id and positive size`);
  })() : (() => {
const size = candidate.size;
return (tabs.length === 0) ? (() => {
return (candidate.tabs.length > 0) ? (() => {
      throw new Error(`workspace pane ${index} contains no valid tabs`);
    })() : (typeof candidate.activeTabId !== 'string' || candidate.activeTabId !== '') ? (() => {
      throw new Error(`empty workspace pane ${index} must declare activeTabId as empty string`);
    })() : (() => {
return { id, size, tabs, activeTabId: '' };
})();
})() : (typeof candidate.activeTabId !== 'string' || !tabs.some((tab) => tab.id === candidate.activeTabId)) ? (() => {
    throw new Error(`workspace pane ${index} activeTabId must reference a declared tab`);
  })() : (() => {
const activeTabId = candidate.activeTabId;
return { id, size, tabs, activeTabId };
})();
})();
})();
})();
}

export function normalizeAndroidWorkspaceState(input: unknown): AndroidWorkspaceState {
return (!input || typeof input !== 'object') ? (() => {
    throw new Error('workspace state must be an object');
  })() : (() => {
const candidate = input as Partial<AndroidWorkspaceState>;
return (!Array.isArray(candidate.panes) || candidate.panes.length === 0) ? (() => {
    throw new Error('workspace state must declare at least one pane');
  })() : (() => {
const panes = candidate.panes.map(normalizeAndroidWorkspacePane);
return (panes.length === 0) ? (() => {
    throw new Error('workspace state must declare at least one valid pane');
  })() : (() => {
const normalizedPanes = distributeEvenPaneSizes(panes);
const activePaneId = typeof candidate.activePaneId === 'string'
    && normalizedPanes.some((pane) => pane.id === candidate.activePaneId)
    ? candidate.activePaneId
    : normalizedPanes[0].id;
return (candidate.quadLayout !== undefined) ? (() => {
return ((candidate.quadLayout !== 'left' && candidate.quadLayout !== 'bottom')
      || panes.length < 1 || panes.length > MAX_QUAD_PANES
      || new Set(panes.map(pane => pane.id)).size !== panes.length) ? (() => {
      throw new Error(`workspace quad layout requires ${MIN_QUAD_PANES} to ${MAX_QUAD_PANES} unique slots and a supported orientation`);
    })() : (() => {
const occupied = panes.filter((pane) => pane.tabs.length > 0);
return (occupied.length <= 1) ? (() => {
      const solo = occupied[0] ?? normalizedPanes.find((pane) => pane.id === activePaneId) ?? normalizedPanes[0]!;
      return { panes: [{ ...solo, size: 1 }], activePaneId: solo.id };
    })() : (() => {
const compacted = distributeEvenPaneSizes(occupied);
const nextActiveId = compacted.some((pane) => pane.id === activePaneId) ? activePaneId : compacted[0]!.id;
return { panes: compacted, activePaneId: nextActiveId, quadLayout: candidate.quadLayout };
})();
})();
})() : (candidate.splitTree === undefined) ? (() => { return { panes: normalizedPanes, activePaneId }; })() : (() => {
const seen = new Set<string>();
const nodes = new Set<string>();
const readTree = (value: unknown): SplitTreeNode<AndroidWorkspaceTab> => {
return (!value || typeof value !== 'object') ? (() => { throw new Error('workspace split tree requires a node'); })() : (() => {
const node = value as SplitTreeNode<AndroidWorkspaceTab>;
return (typeof node.id !== 'string' || !node.id || nodes.has(node.id)) ? (() => { throw new Error('workspace split tree requires unique node ids'); })() : (() => {
nodes.add(node.id);
return (node.type === 'leaf') ? (() => {
const pane = normalizedPanes.find((p) => p.id === node.pane?.id);
return (!pane || seen.has(pane.id)) ? (() => { throw new Error('workspace split tree requires unique declared panes'); })() : (() => {
seen.add(pane.id);
return { id: node.id, type: 'leaf', pane };
})();
})() : (node.type !== 'split' || !['row', 'column'].includes(node.direction)
      || !Number.isFinite(node.ratio) || node.ratio <= 0 || node.ratio >= 1) ? (() => { throw new Error('invalid workspace split branch'); })() : (() => {
return { id: node.id, type: 'split', direction: node.direction, ratio: node.ratio,
      first: readTree(node.first), second: readTree(node.second) };
})();
})();
})();
};
const splitTree = readTree(candidate.splitTree);
return (seen.size !== normalizedPanes.length) ? (() => { throw new Error('workspace split tree must cover every pane'); })() : (() => {
return { panes: normalizedPanes, activePaneId, splitTree };
})();
})();
})();
})();
})();
}

function normalizeLegacyTerminalLayout(input: unknown): TerminalLayoutState | null {
return (!input || typeof input !== 'object') ? (() => {
    return null;
  })() : (() => {
const candidate = input as Partial<TerminalLayoutState>;
return (!('splitEnabled' in candidate)
    && !('splitSecondarySessionId' in candidate)
    && !('splitPaneAssignments' in candidate)) ? (() => {
    return null;
  })() : (() => {
const assignmentsInput = candidate.splitPaneAssignments;
const splitPaneAssignments: TerminalLayoutState['splitPaneAssignments'] = {};
for (let __policyOnce3 = (assignmentsInput && typeof assignmentsInput === 'object') ? 1 : 0; __policyOnce3-- > 0;) {
    __policyT1: for (const [sessionId, paneId] of Object.entries(assignmentsInput as Record<string, unknown>)) {
      for (let __policyOnce9 = (!sessionId.trim()) ? 1 : 0; __policyOnce9-- > 0;) {
        continue __policyT1;
      }
      splitPaneAssignments[sessionId] = paneId === 'secondary' ? 'secondary' : 'primary';
    }
  }
return {
    splitEnabled: Boolean(candidate.splitEnabled),
    splitSecondarySessionId:
      typeof candidate.splitSecondarySessionId === 'string' && candidate.splitSecondarySessionId.trim()
        ? candidate.splitSecondarySessionId.trim()
        : null,
    splitPaneAssignments,
  };
})();
})();
}

function createPane(
  sessionIds: string[],
  paneId: string,
  activeSessionId: string | null,
): AndroidWorkspacePane | null {
return (sessionIds.length === 0) ? (() => {
    return null;
  })() : (() => {
const tabs: AndroidWorkspaceTab[] = sessionIds.map((sessionId) => ({
    id: `tab-${sessionId}`,
    sessionId,
  }));
const resolvedActiveSessionId = activeSessionId && sessionIds.includes(activeSessionId)
    ? activeSessionId
    : sessionIds[0];
return {
    id: paneId,
    size: 1,
    tabs,
    activeTabId: `tab-${resolvedActiveSessionId}`,
  };
})();
}

function migrateLegacyTerminalLayout(
  layout: TerminalLayoutState,
  sessionIds: string[],
  activeSessionId: string | null,
): AndroidWorkspaceState {
return (sessionIds.length === 0) ? (() => {
    return createDefaultWorkspaceState<AndroidWorkspaceTab>({ id: 'tab-init', sessionId: '' });
  })() : (() => {
const uniqueSessionIds = Array.from(new Set(sessionIds.filter(Boolean)));
const primarySessionIds = uniqueSessionIds.filter(
    (sessionId) => layout.splitPaneAssignments[sessionId] !== 'secondary',
  );
const secondarySessionIds = uniqueSessionIds.filter(
    (sessionId) => layout.splitPaneAssignments[sessionId] === 'secondary',
  );
return (!layout.splitEnabled || secondarySessionIds.length === 0) ? (() => {
    return createWorkspaceFromSessions(uniqueSessionIds, activeSessionId);
  })() : (() => {
const primaryPane = createPane(
    primarySessionIds.length > 0 ? primarySessionIds : [uniqueSessionIds[0]],
    'pane-main',
    activeSessionId,
  );
const secondaryPane = createPane(
    secondarySessionIds,
    'pane-secondary',
    layout.splitSecondarySessionId && secondarySessionIds.includes(layout.splitSecondarySessionId)
      ? layout.splitSecondarySessionId
      : activeSessionId,
  );
return (!primaryPane || !secondaryPane) ? (() => {
    return createWorkspaceFromSessions(uniqueSessionIds, activeSessionId);
  })() : (() => {
return {
    panes: distributeEvenPaneSizes([primaryPane, secondaryPane]),
    activePaneId: activeSessionId && secondarySessionIds.includes(activeSessionId)
      ? secondaryPane.id
      : primaryPane.id,
  };
})();
})();
})();
}

export function createWorkspaceFromSessions(
  sessionIds: string[],
  activeSessionId: string | null = null,
): AndroidWorkspaceState {
return (sessionIds.length === 0) ? (() => {
    return createDefaultWorkspaceState<AndroidWorkspaceTab>({ id: 'tab-init', sessionId: '' });
  })() : (() => {
const tabs: AndroidWorkspaceTab[] = sessionIds.map((sessionId) => ({
    id: `tab-${sessionId}`,
    sessionId,
  }));
const resolvedActiveSessionId = activeSessionId && sessionIds.includes(activeSessionId)
    ? activeSessionId
    : sessionIds[0];
const pane: AndroidWorkspacePane = {
    id: 'pane-main',
    size: 1,
    tabs,
    activeTabId: `tab-${resolvedActiveSessionId}`,
  };
return { panes: [pane], activePaneId: pane.id };
})();
}

export function resolvePersistedLiveSessionIds(
  sessionIds: string[] = [],
  activeSessionId: string | null = null,
): string[] {
  const workspace = readPersistedWorkspace(sessionIds, activeSessionId);
  const visiblePaneSessionIds = workspace.panes
    .map((pane) => pane.tabs.find((tab) => tab.id === pane.activeTabId)?.sessionId || null)
    .filter((sessionId): sessionId is string => typeof sessionId === 'string' && sessionId.trim().length > 0);
  return Array.from(new Set(visiblePaneSessionIds));
}

export function readPersistedWorkspace(
  sessionIds: string[] = [],
  activeSessionId: string | null = null,
): AndroidWorkspaceState {
const storage = getBrowserStorage();
return (!storage) ? (() => {
    return createWorkspaceFromSessions(sessionIds, activeSessionId);
  })() : (() => {
const raw = storage.getItem(STORAGE_KEYS.TERMINAL_LAYOUT);
return (raw === null) ? (() => {
    return createWorkspaceFromSessions(sessionIds, activeSessionId);
  })() : (() => {
let parsed: unknown = null;
try {
    parsed = JSON.parse(raw);
  } catch (error) {
    console.error('[workspace-persistence] Failed to parse workspace:', error);
    throw error;
  }
return (parsed && typeof parsed === 'object' && Array.isArray((parsed as Partial<AndroidWorkspaceState>).panes)) ? (() => {
    return normalizeAndroidWorkspaceState(parsed);
  })() : (() => {
const legacyLayout = normalizeLegacyTerminalLayout(parsed);
return (legacyLayout) ? (() => {
    return migrateLegacyTerminalLayout(legacyLayout, sessionIds, activeSessionId);
  })() : (() => {
throw new Error('persisted workspace must match the workspace or legacy terminal layout schema');
})();
})();
})();
})();
}

export function persistWorkspace(workspace: AndroidWorkspaceState): void {
const storage = getBrowserStorage();
return (!storage) ? (() => {
    return;
  })() : (() => {
try {
    storage.setItem(STORAGE_KEYS.TERMINAL_LAYOUT, JSON.stringify(workspace));
  } catch (error) {
    console.error('[workspace-persistence] Failed to persist workspace:', error);
  }
})();
}
