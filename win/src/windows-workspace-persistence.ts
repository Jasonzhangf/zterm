// @policy-table
import {
  createStorageSchemaTable,
  findSplitTreeLeaf,
  type SplitTreeNode,
  type StorageLike,
  type WorkspacePane,
} from '@zterm/shared';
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

function isValidTarget(value: unknown): value is WindowsTerminalTarget {
  const candidate = value as Partial<WindowsTerminalTarget> | null;
  return Boolean(
    candidate
    && typeof candidate === 'object'
    && typeof candidate.bridgeHost === 'string'
    && candidate.bridgeHost.trim().length > 0
    && typeof candidate.bridgePort === 'number'
    && Number.isFinite(candidate.bridgePort)
    && candidate.bridgePort > 0
    && typeof candidate.sessionName === 'string'
    && candidate.sessionName.trim().length > 0,
  );
}

function parseTab(value: unknown): WindowsWorkspaceTab | null {
  const candidate = value as Partial<WindowsWorkspaceTab> | null;
  return (
    !candidate
    || typeof candidate !== 'object'
    || typeof candidate.id !== 'string'
    || candidate.id.trim().length === 0
    || typeof candidate.title !== 'string'
  ) ? null : (candidate.target === null || candidate.target === undefined) ? {
    id: candidate.id.trim(),
    title: candidate.title,
    target: null,
  } : isValidTarget(candidate.target) ? {
    id: candidate.id.trim(),
    title: candidate.title,
    target: {
      bridgeHost: candidate.target.bridgeHost.trim(),
      bridgePort: Math.floor(candidate.target.bridgePort),
      sessionName: candidate.target.sessionName.trim(),
      ...(typeof candidate.target.authToken === 'string' && candidate.target.authToken.length > 0
        ? { authToken: candidate.target.authToken }
        : {}),
    },
  } : null;
}

function parseLeafNode(
  id: string,
  candidate: { pane?: { id?: unknown; tabs?: unknown; activeTabId?: unknown } },
): SplitTreeNode<WindowsWorkspaceTab> | null {
  const rawPane = candidate.pane;
  const rawTabs = Array.isArray(rawPane?.tabs) ? rawPane.tabs : null;
  const tabs = rawTabs ? rawTabs.map(parseTab) : null;
  const validTabs = tabs && tabs.length > 0 && tabs.every((item): item is WindowsWorkspaceTab => item !== null)
    ? tabs
    : null;
  const paneId = typeof rawPane?.id === 'string' && rawPane.id.trim().length > 0 ? rawPane.id.trim() : null;
  const activeTabId = typeof rawPane?.activeTabId === 'string' ? rawPane.activeTabId.trim() : '';
  return (!paneId || !validTabs)
    ? null
    : {
        id,
        type: 'leaf',
        pane: {
          id: paneId,
          tabs: validTabs,
          activeTabId: validTabs.some((tab) => tab.id === activeTabId) ? activeTabId : validTabs[0]!.id,
        },
      };
}

function parseSplitNode(
  id: string,
  split: { direction?: unknown; ratio?: unknown; first?: unknown; second?: unknown },
): SplitTreeNode<WindowsWorkspaceTab> | null {
  const direction = split.direction === 'row' || split.direction === 'column' ? split.direction : null;
  const ratio = typeof split.ratio === 'number' && Number.isFinite(split.ratio)
    ? Math.max(0.1, Math.min(0.9, split.ratio))
    : null;
  const first = parseTree(split.first);
  const second = parseTree(split.second);
  return (!direction || ratio === null || !first || !second)
    ? null
    : { id, type: 'split', direction, ratio, first, second };
}

function parseTree(value: unknown): SplitTreeNode<WindowsWorkspaceTab> | null {
  const candidate = value as Partial<SplitTreeNode<WindowsWorkspaceTab>> | null;
  const id = (candidate && typeof candidate === 'object' && typeof candidate.id === 'string')
    ? candidate.id.trim()
    : '';
  return !id
    ? null
    : candidate?.type === 'leaf'
      ? parseLeafNode(id, candidate as { pane?: { id?: unknown; tabs?: unknown; activeTabId?: unknown } })
      : candidate?.type === 'split'
        ? parseSplitNode(id, candidate as { direction?: unknown; ratio?: unknown; first?: unknown; second?: unknown })
        : null;
}

function projectWindowsPanes(tree: SplitTreeNode<WindowsWorkspaceTab>): WindowsWorkspaceState {
  const firstLeafId = (node: SplitTreeNode<WindowsWorkspaceTab>): string =>
    node.type === 'leaf' ? node.pane.id : firstLeafId(node.first);
  const fallbackId = firstLeafId(tree);
  return {
    tree,
    activePaneId: fallbackId,
    zoomedPaneId: null,
    get panes() {
      const project = (node: SplitTreeNode<WindowsWorkspaceTab>, size: number): WorkspacePane<WindowsWorkspaceTab>[] =>
        node.type === 'leaf'
          ? [{ ...node.pane, size }]
          : [...project(node.first, size * node.ratio), ...project(node.second, size * (1 - node.ratio))];
      return project(this.tree, 1);
    },
  };
}

function hydrateWindowsWorkspaceState(
  parsed: Partial<SerializedWindowsWorkspaceState> | null,
  tree: SplitTreeNode<WindowsWorkspaceTab>,
): WindowsWorkspaceState {
  const base = projectWindowsPanes(tree);
  const activePaneId = typeof parsed?.activePaneId === 'string' && findSplitTreeLeaf(tree, parsed.activePaneId)
    ? parsed.activePaneId
    : base.activePaneId;
  const zoomedPaneId = typeof parsed?.zoomedPaneId === 'string' && findSplitTreeLeaf(tree, parsed.zoomedPaneId)
    ? parsed.zoomedPaneId
    : null;
  return { ...base, activePaneId, zoomedPaneId };
}

function parseSerializedWindowsWorkspace(raw: string): WindowsWorkspaceState | null {
  const parsed = JSON.parse(raw) as Partial<SerializedWindowsWorkspaceState> | null;
  const tree = parsed?.version === 1 ? parseTree(parsed.tree) : null;
  return tree ? hydrateWindowsWorkspaceState(parsed, tree) : null;
}

export const WINDOWS_WORKSPACE_STORAGE_TABLE = createStorageSchemaTable({
  layout: {
    kind: 'custom',
    key: WINDOWS_WORKSPACE_LAYOUT_STORAGE_KEY,
    fallback: null as WindowsWorkspaceState | null,
    parse: (raw): WindowsWorkspaceState | null => (raw ? parseSerializedWindowsWorkspace(raw) : null),
    serialize: (state: WindowsWorkspaceState | null) =>
      (!state)
        ? null
        : JSON.stringify({
            version: 1,
            tree: state.tree,
            activePaneId: state.activePaneId,
            zoomedPaneId: state.zoomedPaneId,
          } satisfies SerializedWindowsWorkspaceState),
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
