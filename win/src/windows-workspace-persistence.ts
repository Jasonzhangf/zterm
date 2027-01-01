// @policy-table
import {
  createStorageSchemaTable,
  type SplitTreeNode,
  type StorageLike,
  type WorkspacePane,
} from '@zterm/shared';
import { evalV3ChipCold } from '@zterm/shared/chips/v3-chip-wasm';
import type { WindowsTerminalTarget } from './windows-terminal-session';
import {
  createWindowsWorkspaceState,
  type WindowsWorkspaceState,
  type WindowsWorkspaceTab,
} from './windows-workspace';

export const WINDOWS_WORKSPACE_LAYOUT_STORAGE_KEY = 'zterm:windows:workspace-layout:v1';

interface SerializedWindowsWorkspaceState {
  readonly version: 1;
  readonly tree: SplitTreeNode<WindowsWorkspaceTab>;
  readonly activePaneId: string;
  readonly zoomedPaneId: string | null;
}

function evalWorkspacePolicy<TRes>(req: Record<string, unknown>): TRes {
  return evalV3ChipCold<Record<string, unknown>, TRes>('ios_win_policy_eval', req);
}

function parseTarget(value: unknown): WindowsTerminalTarget | null {
  const candidate = (typeof value === 'object' && value !== null && (value as Partial<WindowsTerminalTarget>)) || null;
  const out = evalWorkspacePolicy<{
    target: { bridgeHost: string; bridgePort: number; sessionName: string } | null;
  }>({
    op: 'validate-terminal-target',
    bridgeHost: (candidate && typeof candidate.bridgeHost === 'string' && candidate.bridgeHost) || '',
    bridgePort: (candidate && typeof candidate.bridgePort === 'number' && Number.isFinite(candidate.bridgePort) && candidate.bridgePort) || -1,
    sessionName: (candidate && typeof candidate.sessionName === 'string' && candidate.sessionName) || '',
  });
  const base = out.target;
  const hasAuth = Boolean(candidate && typeof candidate.authToken === 'string' && candidate.authToken.length > 0);
  return (base && ((hasAuth && { ...base, authToken: candidate!.authToken }) || base)) || null;
}

function parseTab(value: unknown): WindowsWorkspaceTab | null {
  const candidate = (typeof value === 'object' && value !== null && (value as Partial<WindowsWorkspaceTab>)) || null;
  const rawId = (candidate && typeof candidate.id === 'string' && candidate.id.trim()) || '';
  const hasTarget = Boolean(candidate && candidate.target !== null && candidate.target !== undefined);
  const parsedTarget = (hasTarget && parseTarget(candidate!.target)) || null;
  const out = evalWorkspacePolicy<{ verdict: string }>({
    op: 'validate-workspace-tab',
    tabId: rawId,
    hasTitle: Boolean(candidate && typeof candidate.title === 'string'),
    hasTarget,
    targetValid: parsedTarget !== null,
  });
  const emptyTab = out.verdict === 'valid-empty-target' && { id: rawId, title: candidate!.title as string, target: null };
  const targetTab = out.verdict === 'valid-with-target' && parsedTarget && { id: rawId, title: candidate!.title as string, target: parsedTarget };
  return emptyTab || targetTab || null;
}

function isNonNullTab(item: WindowsWorkspaceTab | null): item is WindowsWorkspaceTab {
  return item !== null;
}

function countValidTabs(acc: number, item: WindowsWorkspaceTab | null): number {
  return acc + (Number(isNonNullTab(item)));
}

function tabIdOf(tab: WindowsWorkspaceTab): string {
  return tab.id;
}

function parseLeafNode(
  id: string,
  candidate: { pane?: { id?: unknown; tabs?: unknown; activeTabId?: unknown } },
): SplitTreeNode<WindowsWorkspaceTab> | null {
  const rawPane = candidate.pane;
  const rawTabs = (Array.isArray(rawPane?.tabs) && rawPane.tabs) || [];
  const tabs = Array.from(rawTabs, parseTab);
  const paneId = (typeof rawPane?.id === 'string' && rawPane.id.trim()) || '';
  const validCount = tabs.reduce(countValidTabs, 0);
  const out = evalWorkspacePolicy<{ valid: boolean }>({
    op: 'validate-leaf-node',
    paneId,
    tabCount: tabs.length,
    allTabsValid: validCount === tabs.length,
  });
  const validTabs = tabs as WindowsWorkspaceTab[];
  const requestedActive = (typeof rawPane?.activeTabId === 'string' && rawPane.activeTabId.trim()) || '';
  const activeOut = (out.valid && evalWorkspacePolicy<{ tabId: string | null }>({
    op: 'select-active-tab-id',
    tabIds: Array.from(validTabs, tabIdOf),
    requested: requestedActive,
  })) || null;
  return (out.valid && activeOut && activeOut.tabId && {
    id,
    type: 'leaf',
    pane: { id: paneId, tabs: validTabs, activeTabId: activeOut.tabId },
  }) || null;
}

function parseSplitNode(
  id: string,
  split: { direction?: unknown; ratio?: unknown; first?: unknown; second?: unknown },
): SplitTreeNode<WindowsWorkspaceTab> | null {
  const first = parseTree(split.first);
  const second = parseTree(split.second);
  const req: Record<string, unknown> = {
    op: 'validate-split-node',
    direction: (typeof split.direction === 'string' && split.direction) || '',
    ratio: -1,
    hasFirst: first !== null,
    hasSecond: second !== null,
  };
  const setRatio = typeof split.ratio === 'number' && Number.isFinite(split.ratio) && Object.assign(req, { ratio: split.ratio });
  void setRatio;
  const out = evalWorkspacePolicy<{ node: { direction: 'row' | 'column'; ratio: number } | null }>(req);
  return (out.node && first && second && {
    id,
    type: 'split',
    direction: out.node.direction,
    ratio: out.node.ratio,
    first,
    second,
  }) || null;
}

function parseTree(value: unknown): SplitTreeNode<WindowsWorkspaceTab> | null {
  const candidate = (typeof value === 'object' && value !== null && (value as Partial<SplitTreeNode<WindowsWorkspaceTab>>)) || null;
  const id = (candidate && typeof candidate.id === 'string' && candidate.id.trim()) || '';
  const leaf = (id && candidate?.type === 'leaf' && parseLeafNode(id, candidate as { pane?: { id?: unknown; tabs?: unknown; activeTabId?: unknown } })) || null;
  const split = (id && candidate?.type === 'split' && parseSplitNode(id, candidate as { direction?: unknown; ratio?: unknown; first?: unknown; second?: unknown })) || null;
  return leaf || split || null;
}

function collectLeafIds(node: SplitTreeNode<WindowsWorkspaceTab>): string[] {
  const fromLeaf = node.type === 'leaf' && [node.pane.id];
  return fromLeaf || [...collectLeafIds(node.first), ...collectLeafIds(node.second)];
}

function projectNodePanes(
  node: SplitTreeNode<WindowsWorkspaceTab>,
  size: number,
): WorkspacePane<WindowsWorkspaceTab>[] {
  const fromLeaf = node.type === 'leaf' && [{ ...node.pane, size }];
  return fromLeaf || [
    ...projectNodePanes(node.first, size * node.ratio),
    ...projectNodePanes(node.second, size * (1 - node.ratio)),
  ];
}

function projectWindowsPanes(tree: SplitTreeNode<WindowsWorkspaceTab>): WindowsWorkspaceState {
  const leafIds = collectLeafIds(tree);
  return {
    tree,
    activePaneId: leafIds[0] || '',
    zoomedPaneId: null,
    get panes() {
      return projectNodePanes(this.tree, 1);
    },
  };
}

function hydrateWindowsWorkspaceState(
  parsed: Partial<SerializedWindowsWorkspaceState> | null,
  tree: SplitTreeNode<WindowsWorkspaceTab>,
): WindowsWorkspaceState {
  const base = projectWindowsPanes(tree);
  const out = evalWorkspacePolicy<{ activePaneId: string; zoomedPaneId: string | null }>({
    op: 'resolve-hydrated-pane-ids',
    leafIds: collectLeafIds(tree),
    requestedActive: (typeof parsed?.activePaneId === 'string' && parsed.activePaneId) || null,
    requestedZoomed: (typeof parsed?.zoomedPaneId === 'string' && parsed.zoomedPaneId) || null,
  });
  return { ...base, activePaneId: out.activePaneId || base.activePaneId, zoomedPaneId: out.zoomedPaneId };
}

function parseSerializedWindowsWorkspace(raw: string): WindowsWorkspaceState | null {
  const parsed = JSON.parse(raw) as Partial<SerializedWindowsWorkspaceState> | null;
  const versionOk = evalWorkspacePolicy<{ supported: boolean }>({
    op: 'is-supported-schema-version',
    version: (parsed && typeof parsed.version === 'number' && parsed.version) || -1,
  }).supported;
  const tree = (versionOk && parseTree(parsed?.tree)) || null;
  return (tree && hydrateWindowsWorkspaceState(parsed, tree)) || null;
}

function parseLayoutEntry(raw: string | null): WindowsWorkspaceState | null {
  return (raw && parseSerializedWindowsWorkspace(raw)) || null;
}

function serializeLayoutEntry(state: WindowsWorkspaceState | null): string | null {
  return (state && JSON.stringify({
    version: 1,
    tree: state.tree,
    activePaneId: state.activePaneId,
    zoomedPaneId: state.zoomedPaneId,
  } satisfies SerializedWindowsWorkspaceState)) || null;
}

export const WINDOWS_WORKSPACE_STORAGE_TABLE = createStorageSchemaTable({
  layout: {
    kind: 'custom',
    key: WINDOWS_WORKSPACE_LAYOUT_STORAGE_KEY,
    fallback: null as WindowsWorkspaceState | null,
    parse: parseLayoutEntry,
    serialize: serializeLayoutEntry,
  },
});

export function readPersistedWindowsWorkspace(storage?: StorageLike | null): WindowsWorkspaceState {
  try {
    return WINDOWS_WORKSPACE_STORAGE_TABLE.layout.read(storage) ?? createWindowsWorkspaceState();
  } catch {
    return createWindowsWorkspaceState();
  }
}

export function persistWindowsWorkspace(
  state: WindowsWorkspaceState,
  storage?: StorageLike | null,
): void {
  try {
    WINDOWS_WORKSPACE_STORAGE_TABLE.layout.write(state, storage);
  } catch {
    // Best-effort timely persistence; storage quota/private mode must not crash UI.
  }
}
