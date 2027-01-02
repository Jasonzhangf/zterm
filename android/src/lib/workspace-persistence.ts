import { WORKSPACE_HOST_RESOLUTION_ROWS } from './workspace-persistence.tables.generated';
// @policy-pep: Workspace persistence & JSON normalization shell; host resolution policy lives in workspace-persistence.tables.generated.ts (Rust WASM PDP).
import { decideWorkspaceFact } from '@zterm/shared/workspace/workspace-policy-wasm';
import {
  createDefaultWorkspaceState,
  distributeEvenPaneSizes,
  normalizeAtlasPolicyOverride,
  resolvePanelSessionId,
  sessionSemanticOwnersMatch,
  type AtlasPolicyOverride,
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

function failWorkspace(message: string): never {
  throw new Error(message);
}

function readNamedLayouts(): Map<string, AndroidWorkspaceState> {
  const raw = getBrowserStorage()?.getItem(NAMED_LAYOUTS_KEY);
  const parseRecords = (source: string): Map<string, AndroidWorkspaceState> => {
    const records: unknown = JSON.parse(source);
    const list = Array.isArray(records) ? records : failWorkspace('保存的布局列表无效');
    const layouts = new Map<string, AndroidWorkspaceState>();
    list.forEach((record) => {
      const valid = Array.isArray(record) && typeof record[0] === 'string' && Boolean(record[0].trim()) && !layouts.has(record[0]);
      const name = valid ? (record[0] as string) : failWorkspace('保存的布局名称无效');
      layouts.set(name, normalizeAndroidWorkspaceState(record[1]));
    });
    return layouts;
  };
  return raw == null ? new Map() : parseRecords(raw);
}

function stampStreamTabMetadata(tab: AndroidWorkspaceTab): void {
  const content = tab.content;
  const isNonTui = Boolean(content && content.kind !== 'tui');
  const isStream = Boolean(content && (content.kind === 'stream' || content.kind === 'host-browser'));
  tab.sessionId = isNonTui ? tab.id : tab.sessionId;
  const explicitAppSource = isStream && content && content.kind !== 'tui'
    ? (content.ownerName?.trim() || (content.title?.includes(' · ') ? content.title : undefined))
    : undefined;
  const canonicalOwner = isStream && content && content.kind !== 'tui'
    ? extractCanonicalAppName(explicitAppSource, content.appBundleId)
    : undefined;
  const applyOwner = canonicalOwner && content && content.kind !== 'tui'
    ? () => {
        content.ownerName = canonicalOwner;
      }
    : () => undefined;
  applyOwner();
}

export function saveWorkspaceLayout(name: string, layout: AndroidWorkspaceState): void {
  const key = name.trim();
  const storage = getBrowserStorage();
  const ensuredKey = key ? key : failWorkspace('请输入布局名称');
  const ensuredStorage = storage ? storage : failWorkspace('当前设备无法保存布局');
  const layouts = readNamedLayouts();
  const snapshot = normalizeAndroidWorkspaceState(layout);
  snapshot.panes.forEach((pane) => pane.tabs.forEach(stampStreamTabMetadata));
  layouts.set(ensuredKey, snapshot);
  ensuredStorage.setItem(NAMED_LAYOUTS_KEY, JSON.stringify([...layouts]));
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
  const storage = getBrowserStorage();
  const ensuredStorage = !from || !to
    ? failWorkspace('请输入有效的布局名称')
    : storage
      ? storage
      : failWorkspace('当前设备无法修改布局');
  const layouts = readNamedLayouts();
  const applyRename = () => {
    const next = new Map(Array.from(layouts.entries()).map(([k, v]) => [k === from ? to : k, v] as const));
    ensuredStorage.setItem(NAMED_LAYOUTS_KEY, JSON.stringify([...next]));
    renameWorkspaceLayoutSyncBinding(from, to);
  };
  const step = !layouts.get(from)
    ? () => failWorkspace('未找到布局：' + from)
    : from === to
      ? () => undefined
      : layouts.has(to)
        ? () => failWorkspace('已存在同名布局：' + to)
        : applyRename;
  step();
}

export function deleteWorkspaceLayout(name: string): boolean {
  const key = name.trim();
  const runDelete = (): boolean => {
    const storage = getBrowserStorage() ?? failWorkspace('当前设备无法删除布局');
    const layouts = readNamedLayouts();
    const deleted = layouts.delete(key);
    const persist = deleted
      ? () => {
          storage.setItem(NAMED_LAYOUTS_KEY, JSON.stringify([...layouts]));
          deleteWorkspaceLayoutSyncBinding(key);
        }
      : () => undefined;
    persist();
    return deleted;
  };
  return key ? runDelete() : false;
}

export function readWorkspaceLayoutSyncBindings(): Record<string, LocalSyncedLayoutBinding> {
  const raw = getBrowserStorage()?.getItem(LAYOUT_SYNC_BINDINGS_KEY);
  const parseBindings = (source: string): Record<string, LocalSyncedLayoutBinding> => {
    try {
      const parsed = JSON.parse(source) as unknown;
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, LocalSyncedLayoutBinding>)
        : {};
    } catch {
      return {};
    }
  };
  return raw ? parseBindings(raw) : {};
}

export function upsertWorkspaceLayoutSyncBinding(
  layoutName: string,
  binding: LocalSyncedLayoutBinding,
): void {
  const key = layoutName.trim();
  const storage = getBrowserStorage();
  const write = key && storage
    ? () => {
        const all = readWorkspaceLayoutSyncBindings();
        all[key] = binding;
        storage.setItem(LAYOUT_SYNC_BINDINGS_KEY, JSON.stringify(all));
      }
    : () => undefined;
  write();
}

export function deleteWorkspaceLayoutSyncBinding(layoutName: string): void {
  const key = layoutName.trim();
  const storage = getBrowserStorage();
  const remove = key && storage
    ? () => {
        const all = readWorkspaceLayoutSyncBindings();
        const persist = key in all
          ? () => {
              delete all[key];
              storage.setItem(LAYOUT_SYNC_BINDINGS_KEY, JSON.stringify(all));
            }
          : () => undefined;
        persist();
      }
    : () => undefined;
  remove();
}

export function renameWorkspaceLayoutSyncBinding(oldName: string, newName: string): void {
  const from = oldName.trim();
  const to = newName.trim();
  const storage = getBrowserStorage();
  const rename = from && to && from !== to && storage
    ? () => {
        const all = readWorkspaceLayoutSyncBindings();
        const persist = from in all
          ? () => {
              all[to] = all[from];
              delete all[from];
              storage.setItem(LAYOUT_SYNC_BINDINGS_KEY, JSON.stringify(all));
            }
          : () => undefined;
        persist();
      }
    : () => undefined;
  rename();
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
  const hostPort = /^([^:]+):(\d+)$/.exec(trimmed);
  return bracketed?.[1] ?? hostPort?.[1] ?? trimmed;
}

function extractRelayDeviceTokens(ref: string): { canonical: string[]; endpoint: string[] } {
  const rest = ref.slice('relay-device:'.length).trim();
  const colon = rest.indexOf(':');
  const deviceId = (colon >= 0 ? rest.slice(0, colon) : rest).trim();
  const remainder = (colon >= 0 ? rest.slice(colon + 1) : '').trim();
  return {
    canonical: [deviceId, remainder].filter(Boolean),
    endpoint: remainder ? [remainder, stripHostPort(remainder)] : [],
  };
}

function extractBridgePresetTokens(ref: string): { canonical: string[]; endpoint: string[] } {
  const rest = ref.slice('bridge-preset:'.length).trim();
  const daemonIdx = rest.indexOf('::daemon:');
  const endpointPart = (daemonIdx >= 0 ? rest.slice(0, daemonIdx) : rest).trim();
  const daemonId = daemonIdx >= 0 ? rest.slice(daemonIdx + '::daemon:'.length).trim() : '';
  return {
    canonical: [daemonId].filter(Boolean),
    endpoint: [
      ...(endpointPart ? [endpointPart, stripHostPort(endpointPart)] : []),
      ...(rest && rest !== endpointPart ? [rest] : []),
    ],
  };
}

function extractConnectionRefTokens(ref: string): {
  canonicalTokens: ReadonlySet<string>;
  endpointTokens: ReadonlySet<string>;
} {
  const extra = ref.startsWith('relay-device:')
    ? extractRelayDeviceTokens(ref)
    : ref.startsWith('bridge-preset:')
      ? extractBridgePresetTokens(ref)
      : { canonical: [], endpoint: [] };
  return {
    canonicalTokens: new Set([ref, ...extra.canonical]),
    endpointTokens: new Set([ref, stripHostPort(ref), ...extra.endpoint]),
  };
}


/** Resolves a persisted workspace connectionRef to its live Host record across id, canonical IDs, and endpoint IPs. */
export function resolveWorkspaceHostByConnectionRef(
  hosts: readonly Host[],
  connectionRef: string | undefined,
): Host | undefined {
  const ref = connectionRef?.trim();
  const resolveNonEmpty = (targetRef: string): Host | undefined => {
    const { canonicalTokens, endpointTokens } = extractConnectionRefTokens(targetRef);
    const byId = hosts.find((host) => host.id.trim() === targetRef);
    const canonicalMatches = hosts.filter((host) =>
      [host.daemonHostId?.trim(), host.relayHostId?.trim(), host.relayDeviceId?.trim()]
        .some((id) => Boolean(id && canonicalTokens.has(id))),
    );
    const endpointMatches = hosts.filter((host) => {
      const bridgeHost = host.bridgeHost?.trim() || '';
      const bridgeEndpoint = bridgeHost && host.bridgePort ? bridgeHost + ':' + String(host.bridgePort) : '';
      const candidateHosts = [
        bridgeHost,
        bridgeEndpoint,
        host.tailscaleHost?.trim() || '',
        host.ipv4Host?.trim() || '',
        host.ipv6Host?.trim() || '',
        ...(host.relayEndpointCandidates ?? []).flatMap((candidate) => {
          const ch = candidate.host?.trim() || '';
          return ch ? [ch, candidate.port ? ch + ':' + String(candidate.port) : ''] : [];
        }),
      ].filter(Boolean);
      return candidateHosts.some((item) => endpointTokens.has(item) || endpointTokens.has(stripHostPort(item)));
    });
    const decision = decideWorkspaceFact(WORKSPACE_HOST_RESOLUTION_ROWS, {
      id: Boolean(byId),
      canonical: canonicalMatches.length === 1,
      endpoint: endpointMatches.length === 1,
      none: true,
    });
    const byTier: Record<'id' | 'canonical' | 'endpoint' | 'none', Host | undefined> = {
      id: byId,
      canonical: canonicalMatches[0],
      endpoint: endpointMatches[0],
      none: undefined,
    };
    return byTier[decision.tier];
  };
  return !ref || hosts.length === 0 ? undefined : resolveNonEmpty(ref);
}

export function workspaceStreamHost(hosts: readonly Host[], session: Session) {
  const matches = hosts.filter(host => sessionSemanticOwnersMatch(host, session));
  return matches.find(host => host.id === session.hostId) ?? (matches.length === 1 ? matches[0] : undefined);
}

export function workspaceStreamSelection(
  connectionRef: string,
  target: RemoteWindowStreamTargetManifest,
  kind: StreamContent['kind'],
  options?: { streamIsolation?: 'solo'; virtualDisplaySizeMode?: 'manual' | 'adaptive' },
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
    ...(options?.virtualDisplaySizeMode === 'manual' || options?.virtualDisplaySizeMode === 'adaptive'
      ? { virtualDisplaySizeMode: options.virtualDisplaySizeMode }
      : {}),
  };
}

function normalizeWorkspaceContent(input: unknown): WorkspaceContent {
  const value = input && typeof input === 'object'
    ? (input as Record<string, unknown>)
    : failWorkspace('workspace content must be an object');
  const buildStreamContent = (): WorkspaceContent => {
    const adaptedAppRef = typeof value.adaptedAppRef === 'string' && value.adaptedAppRef.trim() ? value.adaptedAppRef.trim() : undefined;
    const adaptedAppBundleId = typeof value.adaptedAppBundleId === 'string' && value.adaptedAppBundleId.trim() ? value.adaptedAppBundleId.trim() : undefined;
    const adaptedAppOwnerName = typeof value.adaptedAppOwnerName === 'string' && value.adaptedAppOwnerName.trim() ? value.adaptedAppOwnerName.trim() : undefined;
    const adaptedAppTitle = typeof value.adaptedAppTitle === 'string' && value.adaptedAppTitle.trim() ? value.adaptedAppTitle.trim() : undefined;
    return {
      kind: value.kind as 'stream' | 'host-browser',
      connectionRef: (value.connectionRef as string).trim(),
      targetRef: (value.targetRef as string).trim(),
      ...workspaceStreamMetadata(value as unknown as StreamContent),
      ...(adaptedAppRef ? { adaptedAppRef } : {}),
      ...(adaptedAppBundleId ? { adaptedAppBundleId } : {}),
      ...(adaptedAppOwnerName ? { adaptedAppOwnerName } : {}),
      ...(adaptedAppTitle ? { adaptedAppTitle } : {}),
      ...(value.streamIsolation === 'solo' ? { streamIsolation: 'solo' as const } : {}),
      ...(value.virtualDisplaySizeMode === 'manual' || value.virtualDisplaySizeMode === 'adaptive'
        ? { virtualDisplaySizeMode: value.virtualDisplaySizeMode }
        : {}),
    };
  };
  const isTui = value.kind === 'tui' && typeof value.sessionId === 'string' && Boolean(value.sessionId.trim());
  const isStream = (value.kind === 'stream' || value.kind === 'host-browser')
    && typeof value.connectionRef === 'string' && Boolean(value.connectionRef.trim())
    && typeof value.targetRef === 'string' && Boolean(value.targetRef.trim());
  return isTui
    ? {
        kind: 'tui',
        sessionId: (value.sessionId as string).trim(),
        ...(typeof value.connectionRef === 'string' ? { connectionRef: value.connectionRef } : {}),
      }
    : isStream
      ? buildStreamContent()
      : failWorkspace('workspace content has an invalid kind or stable reference');
}

export function normalizeWorkspaceBook(input: unknown): WorkspaceBook {
  const candidate = input && typeof input === 'object'
    ? (input as Partial<WorkspaceBook>)
    : failWorkspace('workspace book must be an object');
  const rawPages = candidate.version === 1 && Array.isArray(candidate.pages) && candidate.pages.length > 0
    ? candidate.pages
    : failWorkspace('workspace book must declare version 1 and at least one page');
  const ids = new Set<string>();
  const pages = rawPages.map((page, index) => {
    const valid = page && typeof page === 'object' && typeof page.id === 'string' && Boolean(page.id.trim()) && !ids.has(page.id);
    const id = valid ? page.id : failWorkspace('workspace book page ' + String(index) + ' requires a unique id');
    ids.add(id);
    const layout = normalizeAndroidWorkspaceState(page.layout);
    layout.panes.forEach((pane) => pane.tabs.forEach((tab) => {
      tab.content ??= { kind: 'tui', sessionId: tab.sessionId };
    }));
    return { id, title: typeof page.title === 'string' ? page.title : id, layout };
  });
  const activeWorkspaceId = typeof candidate.activeWorkspaceId === 'string' && ids.has(candidate.activeWorkspaceId)
    ? candidate.activeWorkspaceId
    : pages[0]!.id;
  return { version: 1, activeWorkspaceId, autoRestore: candidate.autoRestore !== false, pages };
}

export function readPersistedWorkspaceBook(): WorkspaceBook | null {
  const raw = getBrowserStorage()?.getItem(WORKSPACE_BOOK_STORAGE_KEY);
  return raw === null || raw === undefined ? null : normalizeWorkspaceBook(JSON.parse(raw));
}

export function persistWorkspaceBook(book: WorkspaceBook): void {
  const storage = getBrowserStorage();
  const persist = storage
    ? () => storage.setItem(WORKSPACE_BOOK_STORAGE_KEY, JSON.stringify(normalizeWorkspaceBook(book)))
    : () => undefined;
  persist();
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
  const candidate = input && typeof input === 'object'
    ? (input as Partial<AndroidWorkspaceTab>)
    : failWorkspace('workspace pane ' + String(paneIndex) + ' tab ' + String(tabIndex) + ' must be an object');
  const id = typeof candidate.id === 'string' ? candidate.id.trim() : '';
  const sessionId = typeof candidate.sessionId === 'string' ? candidate.sessionId.trim() : '';
  const ensuredId = id && sessionId
    ? id
    : failWorkspace('workspace pane ' + String(paneIndex) + ' tab ' + String(tabIndex) + ' must declare explicit id and sessionId');
  const content = candidate.content === undefined ? undefined : normalizeWorkspaceContent(candidate.content);
  return { id: ensuredId, sessionId, ...(content ? { content } : {}) };
}

function normalizeAndroidWorkspacePane(input: unknown, index: number): AndroidWorkspacePane {
  const candidate = input && typeof input === 'object'
    ? (input as Partial<AndroidWorkspacePane>)
    : failWorkspace('workspace pane ' + String(index) + ' must be an object');
  const rawTabs = Array.isArray(candidate.tabs)
    ? candidate.tabs
    : failWorkspace('workspace pane ' + String(index) + ' must declare tabs');
  const tabs = rawTabs.map((tab, tabIndex) => normalizeAndroidWorkspaceTab(tab, index, tabIndex));
  const id = typeof candidate.id === 'string' ? candidate.id.trim() : '';
  const validSize = id && typeof candidate.size === 'number' && Number.isFinite(candidate.size) && candidate.size > 0;
  const size = validSize
    ? (candidate.size as number)
    : failWorkspace('workspace pane ' + String(index) + ' must declare explicit id and positive size');
  const activeTabId = tabs.length === 0
    ? (rawTabs.length > 0
        ? failWorkspace('workspace pane ' + String(index) + ' contains no valid tabs')
        : candidate.activeTabId === ''
          ? ''
          : failWorkspace('empty workspace pane ' + String(index) + ' must declare activeTabId as empty string'))
    : (typeof candidate.activeTabId === 'string' && tabs.some((tab) => tab.id === candidate.activeTabId)
        ? candidate.activeTabId
        : failWorkspace('workspace pane ' + String(index) + ' activeTabId must reference a declared tab'));
  return { id, size, tabs, activeTabId };
}

const VALID_QUAD_LAYOUTS = new Set(['auto', 'left', 'right', 'bottom', 'top']);
const VALID_QUAD_MAIN_COLUMNS = new Set<number>([1, 2, 3]);

function normalizePersistedAtlasOverrideMeta(
  candidate: Partial<AndroidWorkspaceState>,
): { atlasPolicyOverride?: AtlasPolicyOverride } {
  return candidate.atlasPolicyOverride !== undefined
    ? { atlasPolicyOverride: normalizeAtlasPolicyOverride(candidate.atlasPolicyOverride) }
    : {};
}

function normalizePersistedQuadMainMeta(
  candidate: Partial<AndroidWorkspaceState>,
  validPaneIds: ReadonlySet<string>,
): {
  quadMainColumns?: 1 | 2 | 3;
  quadMainPaneIds?: string[];
  atlasPolicyOverride?: AtlasPolicyOverride;
} {
  const quadMainColumns = typeof candidate.quadMainColumns === 'number' && VALID_QUAD_MAIN_COLUMNS.has(candidate.quadMainColumns)
    ? (candidate.quadMainColumns as 1 | 2 | 3)
    : undefined;
  const rawMainIds = Array.isArray(candidate.quadMainPaneIds) ? candidate.quadMainPaneIds : [];
  const filteredMainIds = rawMainIds
    .filter((id): id is string => typeof id === 'string' && validPaneIds.has(id))
    .filter((id, idx, arr) => arr.indexOf(id) === idx);
  return {
    ...(quadMainColumns !== undefined ? { quadMainColumns } : {}),
    ...(filteredMainIds.length > 0 ? { quadMainPaneIds: filteredMainIds } : {}),
    ...normalizePersistedAtlasOverrideMeta(candidate),
  };
}

function normalizeQuadWorkspaceState(
  candidate: Partial<AndroidWorkspaceState>,
  panes: AndroidWorkspacePane[],
  normalizedPanes: AndroidWorkspacePane[],
  activePaneId: string,
): AndroidWorkspaceState {
  const valid = VALID_QUAD_LAYOUTS.has(String(candidate.quadLayout))
    && panes.length >= 1
    && panes.length <= MAX_QUAD_PANES
    && new Set(panes.map((pane) => pane.id)).size === panes.length;
  const quadLayout = valid
    ? candidate.quadLayout
    : failWorkspace('workspace quad layout requires ' + String(MIN_QUAD_PANES) + ' to ' + String(MAX_QUAD_PANES) + ' unique slots and a supported orientation');
  const occupied = panes.filter((pane) => pane.tabs.length > 0);
  const compacted = distributeEvenPaneSizes(occupied);
  const nextActiveId = compacted.some((pane) => pane.id === activePaneId) ? activePaneId : compacted[0]!.id;
  const solo = occupied[0] ?? normalizedPanes.find((pane) => pane.id === activePaneId) ?? normalizedPanes[0]!;
  const compactedIds = new Set(compacted.map((pane) => pane.id));
  const soloMeta = normalizePersistedAtlasOverrideMeta(candidate);
  const quadMeta = normalizePersistedQuadMainMeta(candidate, compactedIds);
  return occupied.length <= 1
    ? { panes: [{ ...solo, size: 1 }], activePaneId: solo.id, ...soloMeta }
    : {
        panes: compacted,
        activePaneId: nextActiveId,
        quadLayout,
        ...(candidate.quadFlip === true ? { quadFlip: true } : {}),
        ...quadMeta,
      };
}

function normalizeSplitTreeWorkspaceState(
  rawSplitTree: unknown,
  normalizedPanes: AndroidWorkspacePane[],
  activePaneId: string,
): AndroidWorkspaceState {
  const seen = new Set<string>();
  const nodes = new Set<string>();
  const readTree = (value: unknown): SplitTreeNode<AndroidWorkspaceTab> => {
    const node = value && typeof value === 'object'
      ? (value as SplitTreeNode<AndroidWorkspaceTab>)
      : failWorkspace('workspace split tree requires a node');
    const id = typeof node.id === 'string' && node.id && !nodes.has(node.id)
      ? node.id
      : failWorkspace('workspace split tree requires unique node ids');
    nodes.add(id);
    const readLeaf = (): SplitTreeNode<AndroidWorkspaceTab> => {
      const pane = normalizedPanes.find((p) => p.id === (node as Extract<SplitTreeNode<AndroidWorkspaceTab>, { type: 'leaf' }>).pane?.id);
      const validPane = pane && !seen.has(pane.id) ? pane : failWorkspace('workspace split tree requires unique declared panes');
      seen.add(validPane.id);
      return { id, type: 'leaf', pane: validPane };
    };
    const readSplit = (): SplitTreeNode<AndroidWorkspaceTab> => {
      const branch = node as Extract<SplitTreeNode<AndroidWorkspaceTab>, { type: 'split' }>;
      const valid = branch.type === 'split'
        && (branch.direction === 'row' || branch.direction === 'column')
        && Number.isFinite(branch.ratio) && branch.ratio > 0 && branch.ratio < 1;
      return valid
        ? { id, type: 'split', direction: branch.direction, ratio: branch.ratio, first: readTree(branch.first), second: readTree(branch.second) }
        : failWorkspace('invalid workspace split branch');
    };
    return node.type === 'leaf' ? readLeaf() : readSplit();
  };
  const splitTree = readTree(rawSplitTree);
  return seen.size === normalizedPanes.length
    ? { panes: normalizedPanes, activePaneId, splitTree }
    : failWorkspace('workspace split tree must cover every pane');
}

export function normalizeAndroidWorkspaceState(input: unknown): AndroidWorkspaceState {
  const candidate = input && typeof input === 'object'
    ? (input as Partial<AndroidWorkspaceState>)
    : failWorkspace('workspace state must be an object');
  const rawPanes = Array.isArray(candidate.panes) && candidate.panes.length > 0
    ? candidate.panes
    : failWorkspace('workspace state must declare at least one pane');
  const panes = rawPanes.map(normalizeAndroidWorkspacePane);
  const normalizedPanes = distributeEvenPaneSizes(panes);
  const activePaneId = typeof candidate.activePaneId === 'string'
    && normalizedPanes.some((pane) => pane.id === candidate.activePaneId)
    ? candidate.activePaneId
    : normalizedPanes[0].id;
  const paneIds = new Set(normalizedPanes.map((pane) => pane.id));
  const extraMeta = normalizePersistedQuadMainMeta(candidate, paneIds);
  return candidate.quadLayout !== undefined
    ? normalizeQuadWorkspaceState(candidate, panes, normalizedPanes, activePaneId)
    : candidate.splitTree === undefined
      ? { panes: normalizedPanes, activePaneId, ...extraMeta }
      : { ...normalizeSplitTreeWorkspaceState(candidate.splitTree, normalizedPanes, activePaneId), ...extraMeta };
}

function normalizeLegacyTerminalLayout(input: unknown): TerminalLayoutState | null {
  const candidate = input && typeof input === 'object' ? (input as Partial<TerminalLayoutState>) : null;
  const hasLegacyKeys = Boolean(
    candidate
    && ('splitEnabled' in candidate || 'splitSecondarySessionId' in candidate || 'splitPaneAssignments' in candidate),
  );
  const assignmentsInput = candidate?.splitPaneAssignments;
  const splitPaneAssignments: TerminalLayoutState['splitPaneAssignments'] = assignmentsInput && typeof assignmentsInput === 'object'
    ? Object.fromEntries(
        Object.entries(assignmentsInput as Record<string, unknown>)
          .filter(([sessionId]) => Boolean(sessionId.trim()))
          .map(([sessionId, paneId]) => [sessionId, paneId === 'secondary' ? 'secondary' : 'primary']),
      )
    : {};
  return hasLegacyKeys
    ? {
        splitEnabled: Boolean(candidate!.splitEnabled),
        splitSecondarySessionId:
          typeof candidate!.splitSecondarySessionId === 'string' && candidate!.splitSecondarySessionId.trim()
            ? candidate!.splitSecondarySessionId.trim()
            : null,
        splitPaneAssignments,
      }
    : null;
}

function createPane(
  sessionIds: string[],
  paneId: string,
  activeSessionId: string | null,
): AndroidWorkspacePane | null {
  const resolvedActiveSessionId = activeSessionId && sessionIds.includes(activeSessionId)
    ? activeSessionId
    : sessionIds[0];
  return sessionIds.length === 0
    ? null
    : {
        id: paneId,
        size: 1,
        tabs: sessionIds.map((sessionId) => ({ id: 'tab-' + sessionId, sessionId })),
        activeTabId: 'tab-' + resolvedActiveSessionId,
      };
}

function migrateLegacyTerminalLayout(
  layout: TerminalLayoutState,
  sessionIds: string[],
  activeSessionId: string | null,
): AndroidWorkspaceState {
  const uniqueSessionIds = Array.from(new Set(sessionIds.filter(Boolean)));
  const primarySessionIds = uniqueSessionIds.filter((id) => layout.splitPaneAssignments[id] !== 'secondary');
  const secondarySessionIds = uniqueSessionIds.filter((id) => layout.splitPaneAssignments[id] === 'secondary');
  const primaryPane = createPane(primarySessionIds.length > 0 ? primarySessionIds : [uniqueSessionIds[0]], 'pane-main', activeSessionId);
  const secondaryPane = createPane(
    secondarySessionIds,
    'pane-secondary',
    layout.splitSecondarySessionId && secondarySessionIds.includes(layout.splitSecondarySessionId)
      ? layout.splitSecondarySessionId
      : activeSessionId,
  );
  return sessionIds.length === 0
    ? createDefaultWorkspaceState<AndroidWorkspaceTab>({ id: 'tab-init', sessionId: '' })
    : !layout.splitEnabled || secondarySessionIds.length === 0 || !primaryPane || !secondaryPane
      ? createWorkspaceFromSessions(uniqueSessionIds, activeSessionId)
      : {
          panes: distributeEvenPaneSizes([primaryPane, secondaryPane]),
          activePaneId: activeSessionId && secondarySessionIds.includes(activeSessionId) ? secondaryPane.id : primaryPane.id,
        };
}

export function createWorkspaceFromSessions(
  sessionIds: string[],
  activeSessionId: string | null = null,
): AndroidWorkspaceState {
  const resolvedActiveSessionId = activeSessionId && sessionIds.includes(activeSessionId)
    ? activeSessionId
    : sessionIds[0];
  const pane: AndroidWorkspacePane = {
    id: 'pane-main',
    size: 1,
    tabs: sessionIds.map((sessionId) => ({ id: 'tab-' + sessionId, sessionId })),
    activeTabId: 'tab-' + resolvedActiveSessionId,
  };
  return sessionIds.length === 0
    ? createDefaultWorkspaceState<AndroidWorkspaceTab>({ id: 'tab-init', sessionId: '' })
    : { panes: [pane], activePaneId: pane.id };
}

export function resolvePersistedLiveSessionIds(
  sessionIds: string[] = [],
  activeSessionId: string | null = null,
): string[] {
  const workspace = readPersistedWorkspace(sessionIds, activeSessionId);
  const visiblePaneSessionIds = workspace.panes
    .map((pane) => resolvePanelSessionId(pane, { fallbackToFirst: false }))
    .filter((sessionId): sessionId is string => typeof sessionId === 'string' && sessionId.trim().length > 0);
  return Array.from(new Set(visiblePaneSessionIds));
}

export function readPersistedWorkspace(
  sessionIds: string[] = [],
  activeSessionId: string | null = null,
): AndroidWorkspaceState {
  const storage = getBrowserStorage();
  const raw = storage?.getItem(STORAGE_KEYS.TERMINAL_LAYOUT) ?? null;
  const parseStored = (source: string): AndroidWorkspaceState => {
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(source);
    } catch (error) {
      console.error('[workspace-persistence] Failed to parse workspace:', error);
      throw error;
    }
    const legacyLayout = normalizeLegacyTerminalLayout(parsed);
    return parsed && typeof parsed === 'object' && Array.isArray((parsed as Partial<AndroidWorkspaceState>).panes)
      ? normalizeAndroidWorkspaceState(parsed)
      : legacyLayout
        ? migrateLegacyTerminalLayout(legacyLayout, sessionIds, activeSessionId)
        : failWorkspace('persisted workspace must match the workspace or legacy terminal layout schema');
  };
  return raw === null ? createWorkspaceFromSessions(sessionIds, activeSessionId) : parseStored(raw);
}

export function persistWorkspace(workspace: AndroidWorkspaceState): void {
  const storage = getBrowserStorage();
  const write = storage
    ? () => {
        try {
          storage.setItem(STORAGE_KEYS.TERMINAL_LAYOUT, JSON.stringify(workspace));
        } catch (error) {
          console.error('[workspace-persistence] Failed to persist workspace:', error);
        }
      }
    : () => undefined;
  write();
}

export { WORKSPACE_HOST_RESOLUTION_ROWS };
