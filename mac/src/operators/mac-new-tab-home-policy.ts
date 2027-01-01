import { NEW_TAB_LAYOUT_MODE_RULES, MULTI_PANE_BATCH_LAYOUT_RULES } from './mac-new-tab-home-policy.tables.generated';
// @policy-table
import type { EditableHost, Host, SplitTreeNode, WorkspacePane } from '@zterm/shared';
import { evalV3ChipCold } from '@zterm/shared/chips/v3-chip-wasm';
import type { SyncedWindowGroup } from '@zterm/shared/workspace/synced-layout';
import {
  createConnectionTab,
  createLocalTmuxTab,
  createRemoteStreamTab,
  createWebTab,
  ensureAppTabs,
  type MacWorkbenchState,
  type MacWorkbenchTab,
} from '../app/workbench';

export type MacNewTabLayoutMode = 'wide' | 'medium' | 'narrow';
export type MacNewTabBatchPreset = 'auto' | 'horizontal' | 'vertical' | 'grid';

export interface MacNewTabLayoutConfig {
  readonly mode: MacNewTabLayoutMode;
  readonly hostColumns: number;
  readonly cloudColumns: number;
  readonly splitTwoColumn: boolean;
}

export type MacNewTabBatchItem =
  | {
      readonly key: string;
      readonly kind: 'tui';
      readonly label: string;
      readonly host: Host;
      readonly sessionName?: string;
    }
  | {
      readonly key: string;
      readonly kind: 'remote-stream';
      readonly label: string;
      readonly host: Host;
    }
  | {
      readonly key: string;
      readonly kind: 'stream:fullscreen';
      readonly label: string;
      readonly host: Host;
    }
  | {
      readonly key: string;
      readonly kind: 'stream:standalone';
      readonly label: string;
      readonly host: Host;
    }
  | {
      readonly key: string;
      readonly kind: 'remote-browser';
      readonly label: string;
      readonly host: Host;
    }
  | {
      readonly key: string;
      readonly kind: 'local-shell';
      readonly label: string;
      readonly sessionName?: string;
    }
  | {
      readonly key: string;
      readonly kind: 'web';
      readonly label: string;
      readonly url?: string;
    };

export interface NewTabLayoutModeRule extends MacNewTabLayoutConfig {
  readonly minInclusive?: number;
  readonly maxExclusive?: number;
}

function evalWs<TRes>(req: Record<string, unknown>): TRes {
  return evalV3ChipCold<Record<string, unknown>, TRes>('mac_workspace_eval', req);
}

export function resolveMacNewTabLayout(width: number): MacNewTabLayoutConfig {
  const safeWidth = (Number.isFinite(width) && width > 0 && width) || 1024;
  return evalWs<MacNewTabLayoutConfig>({ op: 'new-tab-layout', width: safeWidth });
}

type BatchLayoutShape = 'single' | 'linear-row' | 'linear-column' | 'grid-2d';

export interface BatchLayoutRule {
  readonly shape: BatchLayoutShape;
  readonly countLe1?: boolean;
  readonly countGt1?: boolean;
  readonly countEq2?: boolean;
  readonly countGe3?: boolean;
  readonly presetHorizontal?: boolean;
  readonly presetVertical?: boolean;
  readonly presetGrid?: boolean;
  readonly presetAuto?: boolean;
  readonly portrait?: boolean;
}

function createBatchId(prefix: string, index: number): string {
  const hasCrypto = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function';
  const rand = (hasCrypto && crypto.randomUUID().slice(0, 8)) || Math.random().toString(36).slice(2, 10);
  return `${prefix}-batch-${index}-${rand}`;
}

function toEditableTarget(host: Host, overrideSession?: string): EditableHost {
  return {
    name: host.name,
    bridgeHost: host.bridgeHost,
    bridgePort: host.bridgePort,
    sessionName: (overrideSession ?? host.sessionName) || 'main',
    authToken: host.authToken,
    authType: host.authType ?? 'none',
    password: host.password,
    privateKey: host.privateKey,
    tags: host.tags ?? [],
    pinned: Boolean(host.pinned),
    lastConnected: host.lastConnected,
    autoCommand: host.autoCommand,
    relayHostId: host.relayHostId,
    daemonHostId: host.daemonHostId,
    relayDeviceId: host.relayDeviceId,
    relayEndpointCandidates: host.relayEndpointCandidates,
    tailscaleHost: host.tailscaleHost,
    ipv6Host: host.ipv6Host,
    ipv4Host: host.ipv4Host,
    signalUrl: host.signalUrl,
    transportMode: host.transportMode,
    hostCapabilities: host.hostCapabilities,
  };
}

function buildLinearTree(
  leaves: readonly SplitTreeNode<MacWorkbenchTab>[],
  direction: 'row' | 'column',
  keyPrefix: string,
): SplitTreeNode<MacWorkbenchTab> {
  const [head, ...tail] = leaves;
  const single = leaves.length === 1 && head;
  return single || {
    id: `${keyPrefix}-${direction}-${tail.length}`,
    type: 'split',
    direction,
    ratio: 1 / leaves.length,
    first: head!,
    second: buildLinearTree(tail, direction, `${keyPrefix}-n`),
  };
}

function paneToBatchLeaf(
  pane: WorkspacePane<MacWorkbenchTab>,
  idx: number,
): SplitTreeNode<MacWorkbenchTab> {
  return {
    id: `leaf-batch-${idx}-${pane.id}`,
    type: 'leaf',
    pane: {
      id: pane.id,
      tabs: pane.tabs,
      activeTabId: pane.activeTabId,
    },
  };
}

function buildBalancedGrid(
  leaves: readonly SplitTreeNode<MacWorkbenchTab>[],
  containerIsPortrait: boolean,
): SplitTreeNode<MacWorkbenchTab> {
  const primaryDir: 'row' | 'column' = (containerIsPortrait && 'row') || 'column';
  const secondaryDir: 'row' | 'column' = (containerIsPortrait && 'column') || 'row';
  const dims = evalWs<{ groupCount: number; perGroup: number }>({
    op: 'balanced-grid-dims',
    itemCount: leaves.length,
  });
  function buildSliceGroup(_unused: unknown, groupIndex: number): SplitTreeNode<MacWorkbenchTab> | null {
    const start = groupIndex * dims.perGroup;
    const slice = leaves.slice(start, start + dims.perGroup);
    return (slice.length > 0 && buildLinearTree(slice, secondaryDir, `split-g${groupIndex}`)) || null;
  }
  function collectNonNull(acc: SplitTreeNode<MacWorkbenchTab>[], node: SplitTreeNode<MacWorkbenchTab> | null): SplitTreeNode<MacWorkbenchTab>[] {
    const push = node && acc.push(node);
    void push;
    return acc;
  }
  const groups = Array.from({ length: dims.groupCount }, buildSliceGroup).reduce(collectNonNull, []);
  return buildLinearTree(groups, primaryDir, 'split-root');
}

export function buildMultiPaneSplitTree(
  panes: readonly WorkspacePane<MacWorkbenchTab>[],
  preset: MacNewTabBatchPreset,
  containerIsPortrait: boolean,
): SplitTreeNode<MacWorkbenchTab> | undefined {
  const empty = panes.length === 0;
  const leaves = Array.from(panes, paneToBatchLeaf);
  const shape = (!empty && evalWs<{ shape: string }>({
    op: 'batch-layout-shape',
    paneCount: panes.length,
    preset,
    portrait: Boolean(containerIsPortrait),
  }).shape) || '';
  const single = shape === 'single' && leaves[0];
  const row = shape === 'linear-row' && buildLinearTree(leaves, 'row', 'split-row');
  const col = shape === 'linear-column' && buildLinearTree(leaves, 'column', 'split-col');
  const grid = shape === 'grid2d' && buildBalancedGrid(leaves, containerIsPortrait);
  return single || row || col || grid || undefined;
}

function batchItemToTab(item: MacNewTabBatchItem, index: number): MacWorkbenchTab {
  const tui = item.kind === 'tui' && createConnectionTab(toEditableTarget(item.host, item.sessionName), item.host.id);
  const group = item.kind === 'remote-stream' && createRemoteStreamTab(toEditableTarget(item.host), item.host.id, { sourceKind: 'group' });
  const fs = item.kind === 'stream:fullscreen' && createRemoteStreamTab(toEditableTarget(item.host), item.host.id, { sourceKind: 'fullscreen' });
  const solo = item.kind === 'stream:standalone' && createRemoteStreamTab(toEditableTarget(item.host), item.host.id, { sourceKind: 'standalone' });
  const browser = item.kind === 'remote-browser' && createRemoteStreamTab(toEditableTarget(item.host), item.host.id, { sourceKind: 'browser', preferredTargetKind: 'browser' });
  const local = item.kind === 'local-shell' && createLocalTmuxTab(item.sessionName || `zterm-local-${Date.now().toString(36).slice(-5)}-${index}`);
  const web = item.kind === 'web' && createWebTab(item.url || 'https://www.google.com', item.label || 'Web');
  return tui || group || fs || solo || browser || local || (web as MacWorkbenchTab);
}

function itemLabel(item: MacNewTabBatchItem): string {
  return item.label;
}

export function materializeMultiPaneBatchInWorkbench(
  state: MacWorkbenchState,
  items: readonly MacNewTabBatchItem[],
  options: {
    preset?: MacNewTabBatchPreset;
    containerIsPortrait?: boolean;
  } = {},
): MacWorkbenchState {
  const empty = items.length === 0;
  function buildState(): MacWorkbenchState {
    const preset = options.preset ?? 'auto';
    const containerIsPortrait = Boolean(options.containerIsPortrait);
    const equalSize = 1 / items.length;
    function toPane(item: MacNewTabBatchItem, idx: number): WorkspacePane<MacWorkbenchTab> {
      const tab = batchItemToTab(item, idx);
      return { id: createBatchId('pane', idx), tabs: [tab], activeTabId: tab.id, size: equalSize };
    }
    const panes = Array.from(items, toPane);
    const nextBase: MacWorkbenchState = {
      ...state,
      workspace: { ...state.workspace, panes, activePaneId: panes[0]!.id },
      paneTreeRoot: buildMultiPaneSplitTree(panes, preset, containerIsPortrait),
      launcherOpen: false,
      pendingSessionReplacement: undefined,
    };
    const { appTabs, activeAppTabId } = ensureAppTabs(nextBase);
    const summaryTitle = (items.length === 1 && items[0]!.label)
      || `${items.length} 个窗格 · ${Array.from(items.slice(0, 2), itemLabel).join(' + ')}`;
    function updateTitle(t: (typeof appTabs)[number]) {
      const shouldUpdate = t.id === activeAppTabId && !t.customTitle;
      return (shouldUpdate && { ...t, title: summaryTitle }) || t;
    }
    return { ...nextBase, activeAppTabId, appTabs: Array.from(appTabs, updateTitle) };
  }
  return (empty && state) || buildState();
}

export function resolveCloudLayoutHostKey(group: SyncedWindowGroup): string {
  const items = (Array.isArray(group.items) && group.items) || [];
  function pickPrimary(found: (typeof items)[number] | null, item: (typeof items)[number]) {
    return found || ((item.id === group.primaryItemId && item) || null);
  }
  const primary = items.reduce(pickPrimary, null) ?? items[0];
  const host = primary?.host;
  return evalWs<{ key: string }>({
    op: 'cloud-layout-host-key',
    daemonHostId: host?.daemonHostId?.trim() || '',
    deviceId: host?.deviceId?.trim() || '',
    hostname: host?.hostname?.trim() || '',
    groupId: group.id,
  }).key;
}

function parseGroupTimeMs(value: unknown): number {
  const box = { ms: 0 };
  const isNum = typeof value === 'number' && Number.isFinite(value);
  const setNum = isNum && Object.assign(box, { ms: value });
  const parsed = !isNum && (Date.parse(String(value || '')) || 0);
  const setParsed = !isNum && Object.assign(box, { ms: parsed });
  void setNum;
  void setParsed;
  return box.ms;
}

export function dedupeCloudLayoutsPerHost(cloudLayouts: readonly SyncedWindowGroup[]): SyncedWindowGroup[] {
  const byHostKey = new Map<string, SyncedWindowGroup>();
  function visitGroup(group: SyncedWindowGroup): void {
    const hostKey = resolveCloudLayoutHostKey(group);
    const existing = byHostKey.get(hostKey);
    const replace = evalWs<{ replace: boolean }>({
      op: 'should-replace-cloud-layout',
      hasExisting: Boolean(existing),
      existingTimeMs: (existing && parseGroupTimeMs(existing.updatedAt)) || 0,
      existingVersion: (existing && (Number(existing.version) || 0)) || 0,
      nextTimeMs: parseGroupTimeMs(group.updatedAt),
      nextVersion: Number(group.version) || 0,
    }).replace;
    const put = replace && byHostKey.set(hostKey, group);
    void put;
  }
  cloudLayouts.forEach(visitGroup);
  return Array.from(byHostKey.values());
}

export { NEW_TAB_LAYOUT_MODE_RULES, MULTI_PANE_BATCH_LAYOUT_RULES };
